/* calc.js — Single source of truth for the FSMA exemption calculation.
 *
 * This is the ONLY place the exemption rule and the 3-year averaging live.
 * Both the app (app.js, in the browser) and the test suite (test_scenarios.js,
 * in Node) call computeExemption() so the shipped code is exactly what the
 * tests verify. Do not duplicate this logic anywhere else.
 *
 * Input model (matches what the UI stores in state.sales):
 *   sales = {
 *     produce: [v, v, v],   // index 0 = oldest year, 2 = newest
 *     food:    [v, v, v],
 *     local:   [v, v, v]
 *   }
 *   Each v is either a NUMBER or "" (blank).
 *     - blank ("")  => the farm was NOT in business that year; the year is
 *                      excluded from the rolling-average denominator.
 *     - 0 (number)  => the farm WAS in business but had $0 of that sale type;
 *                      the year IS counted in the denominator.
 *   This blank-vs-zero distinction is load-bearing for new/partial-year farms,
 *   which is why the UI tells farmers to leave a year blank only if they were
 *   not yet in business.
 *
 * The exemption rule (21 CFR Part 112), in priority order:
 *   1. Fully exempt / not covered (§ 112.4(a)): rolling-average produce sales
 *      do NOT exceed the inflation-adjusted produce threshold. Coverage applies
 *      only to farms with "more than" the threshold, so "<=" is exempt.
 *   2. Qualified exemption (§ 112.5): rolling-average TOTAL FOOD sales are
 *      strictly LESS THAN the food threshold AND sales to qualified end-users
 *      exceed sales to all other buyers (i.e. local > 50% of total food).
 *   3. Otherwise: not exempt (fully covered).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;          // Node (test suites)
  } else {
    root.FSMACalc = api;           // Browser (window.FSMACalc)
  }
})(typeof self !== 'undefined' ? self : this, function () {

  // A field is "blank" only when it is an empty value — NOT when it is 0.
  function isBlank(v) {
    return v === '' || v === null || v === undefined;
  }

  // Numeric value of a stored field, ignoring commas; blank/invalid => 0.
  function toNum(v) {
    if (isBlank(v)) return 0;
    const n = parseFloat(String(v).replace(/,/g, '').trim());
    return isNaN(n) ? 0 : n;
  }

  // Format a rolling average dollar amount for screen and print. Uses whole
  // dollars normally, but switches to cents when whole-dollar rounding would
  // visually tie a threshold that the exact figure is strictly above or below
  // (e.g. $34,324.33 vs $34,324 limit, or $686,475.67 vs $686,476 limit).
  function formatAvgCurrency(exactValue, threshold) {
    const rounded = Math.round(exactValue);
    if (threshold !== undefined && rounded === threshold && exactValue !== threshold) {
      return `$${exactValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return `$${rounded.toLocaleString('en-US')}`;
  }

  // Format a QEU share percentage so a near-50% figure never displays "50.0%"
  // when it strictly passed (>50%) or strictly failed (<50%).
  function formatLocalPct(sumLocal, sumFood) {
    if (sumFood <= 0) return '0.0';
    const pct = (sumLocal / sumFood) * 100;
    if (sumLocal > sumFood * 0.5 && pct < 50.05) return '>50.0';
    if (sumLocal < sumFood * 0.5 && pct >= 49.95) return '<50.0';
    return pct.toFixed(1);
  }

  // Add thousands separators to a numeric-ish string, preserving a leading minus
  // sign (so negative typos trigger validation instead of turning positive) and
  // preserving a decimal part.
  function formatWithCommas(value) {
    const str = String(value);
    const isNeg = str.trim().startsWith('-');
    const cleaned = str.replace(/[^\d.]/g, '');
    if (cleaned === '') return isNeg ? '-' : '';
    const parts = cleaned.split('.');
    let intPart = parts[0].replace(/^0+(?=\d)/, '');
    if (intPart === '') intPart = '0';
    intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const sign = isNeg ? '-' : '';
    return parts.length > 1 ? `${sign}${intPart}.${parts.slice(1).join('')}` : `${sign}${intPart}`;
  }

  // Validate a single year's raw inputs (strings, numbers, or "").
  // Returns null if valid, or a clear user-facing error message.
  function validateSalesRow(produceRaw, foodRaw, localRaw, yearLabel) {
    const pBlank = isBlank(produceRaw) || String(produceRaw).replace(/,/g, '').trim() === '';
    const fBlank = isBlank(foodRaw) || String(foodRaw).replace(/,/g, '').trim() === '';
    const lBlank = isBlank(localRaw) || String(localRaw).replace(/,/g, '').trim() === '';

    // All-blank year means "not yet in business" — always valid.
    if (pBlank && fBlank && lBlank) return null;

    const pVal = toNum(produceRaw);
    const fVal = toNum(foodRaw);
    const lVal = toNum(localRaw);

    if (pVal < 0 || fVal < 0 || lVal < 0 ||
        String(produceRaw).trim() === '-' ||
        String(foodRaw).trim() === '-' ||
        String(localRaw).trim() === '-') {
      return `In ${yearLabel}, sales values cannot be negative. Please enter $0 or greater.`;
    }

    // Prevent silently treating a skipped Produce Sales box as $0 -> false "Fully Exempt".
    if (pBlank && (!fBlank || !lBlank)) {
      return `In ${yearLabel}, please enter Gross Produce Sales (enter $0 if your farm had no produce sales that year).`;
    }

    if (fBlank && pVal > 0) {
      return `In ${yearLabel}, please enter Total Food Sales (must be at least $${pVal.toLocaleString('en-US')} because Total Food Sales includes your Gross Produce Sales).`;
    }

    if (pVal > fVal) {
      return `In ${yearLabel}, Produce Sales ($${pVal.toLocaleString('en-US')}) cannot be greater than Total Food Sales ($${fVal.toLocaleString('en-US')}).`;
    }

    if (lVal > fVal) {
      return `In ${yearLabel}, Qualified End-User Sales ($${lVal.toLocaleString('en-US')}) cannot be greater than Total Food Sales ($${fVal.toLocaleString('en-US')}).`;
    }

    return null;
  }

  // Extract a US state/territory code from an address string without false
  // positives on street suffixes like "Maple Ct" (CT) or "Oak La" (LA).
  // Requires either "District of Columbia", a comma before an uppercase 2-letter
  // state code (", ME" / ", ME 04000"), or an uppercase 2-letter code followed by
  // a 5-digit ZIP ("Anytown ME 04000").
  function detectStateFromAddress(addressVal, validCodes) {
    const str = String(addressVal || '').trim();
    if (!str) return null;

    if (/\bDistrict of Columbia\b/i.test(str)) {
      return validCodes && validCodes.DC ? 'DC' : null;
    }

    const commaMatch = str.match(/,\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/);
    if (commaMatch) {
      const code = commaMatch[1];
      return !validCodes || validCodes[code] ? code : null;
    }

    const zipMatch = str.match(/\s([A-Z]{2})\s+\d{5}(?:-\d{4})?\s*$/);
    if (zipMatch) {
      const code = zipMatch[1];
      return !validCodes || validCodes[code] ? code : null;
    }

    return null;
  }

  // Decide the exemption status from the rolling-average figures.
  // Kept as its own function so the rule is expressed exactly once.
  function classify(exactAvgProduce, exactAvgFood, sumLocal, sumFood, yearData) {
    if (exactAvgProduce <= yearData.produce_threshold) return 'exempt';
    if (exactAvgFood < yearData.total_food_threshold && sumLocal > (sumFood * 0.5)) return 'qualified';
    return 'not_exempt';
  }

  function computeExemption(sales, yearData) {
    let sumProduce = 0, sumFood = 0, sumLocal = 0;
    let activeYearsCount = 0;

    for (let i = 0; i < 3; i++) {
      sumProduce += toNum(sales.produce[i]);
      sumFood += toNum(sales.food[i]);
      sumLocal += toNum(sales.local[i]);

      // A year counts toward the average if the farm reported ANY figure for it
      // (including an explicit 0). All-blank years are treated as not-in-business.
      if (!isBlank(sales.produce[i]) || !isBlank(sales.food[i]) || !isBlank(sales.local[i])) {
        activeYearsCount++;
      }
    }

    const hasInputs = activeYearsCount > 0;
    const denominator = activeYearsCount || 1;

    const exactAvgProduce = sumProduce / denominator;
    const exactAvgFood = sumFood / denominator;
    const exactAvgLocal = sumLocal / denominator;

    const avgProduce = Math.round(exactAvgProduce);
    const avgFood = Math.round(exactAvgFood);
    const avgLocal = Math.round(exactAvgLocal);
    const avgProduceDisplay = formatAvgCurrency(exactAvgProduce, yearData && yearData.produce_threshold);
    const avgFoodDisplay = formatAvgCurrency(exactAvgFood, yearData && yearData.total_food_threshold);
    const avgLocalDisplay = formatAvgCurrency(exactAvgLocal);
    // Percent from the same totals the § 112.5 decision uses (sumLocal vs sumFood),
    // shown to one decimal with >50.0 / <50.0 guards so a near-50% result never
    // reads "50.0%" while strictly passing or failing.
    const localPctExact = sumFood > 0 ? (sumLocal / sumFood) * 100 : 0;
    const localPctDisplay = formatLocalPct(sumLocal, sumFood);
    const localPct = Math.round(localPctExact);

    const status = classify(exactAvgProduce, exactAvgFood, sumLocal, sumFood, yearData);

    return {
      hasInputs,
      activeYearsCount,
      sumProduce, sumFood, sumLocal,
      exactAvgProduce, exactAvgFood, exactAvgLocal,
      avgProduce, avgFood, avgLocal,
      avgProduceDisplay, avgFoodDisplay, avgLocalDisplay,
      localPctExact, localPctDisplay, localPct,
      status
    };
  }

  return {
    computeExemption,
    classify,
    toNum,
    isBlank,
    formatAvgCurrency,
    formatLocalPct,
    formatWithCommas,
    validateSalesRow,
    detectStateFromAddress
  };
});

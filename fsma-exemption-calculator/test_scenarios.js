// test_scenarios.js
// Calculation tests for the FSMA Exemption Calculator.
//
// These run against the SAME function the app ships (calc.js → computeExemption),
// so a pass here means the live calculator behaves identically. Run with:
//   node test_scenarios.js
//
// Sales arrays are [oldest, middle, newest]. Each entry is a NUMBER or ""
// (blank). A blank year means "not in business that year" and is left out of
// the rolling-average denominator; an explicit 0 means "in business, no sales"
// and IS counted — mirroring exactly what a farmer types into the app.

const {
  computeExemption,
  formatAvgCurrency,
  formatLocalPct,
  formatWithCommas,
  validateSalesRow,
  detectStateFromAddress
} = require('./calc.js');
const thresholds = require('./thresholds.json');

const scenarios = [
  {
    name: "Persona A: Clara Vance (Small diversified veg grower, Maine)",
    assessmentYear: "2026",
    sales: {
      produce: [28000, 31000, 29000],
      food: [28000, 31000, 29000],
      local: [28000, 31000, 29000]
    },
    expectedStatus: "exempt"
  },
  {
    name: "Persona B: Jedediah Miller (Large dairy, beef, hay & small pumpkin patch, Pennsylvania)",
    assessmentYear: "2026",
    sales: {
      produce: [42000, 48000, 45000],
      food: [1100000, 1300000, 1200000],
      local: [1100000, 1300000, 1200000]
    },
    expectedStatus: "not_exempt"
  },
  {
    name: "Persona C: Liam O'Connor (Mid-size berry orchard + jams, Oregon)",
    assessmentYear: "2026",
    sales: {
      produce: [75000, 85000, 80000],
      food: [480000, 520000, 500000],
      local: [290000, 310000, 300000]
    },
    expectedStatus: "qualified"
  },
  {
    name: "Persona D: Sophia Russo (New farm, only in business the newest year, Massachusetts)",
    assessmentYear: "2026",
    // Blank earlier years => not in business yet; average divides by 1, not 3.
    sales: {
      produce: ["", "", 28000],
      food: ["", "", 40000],
      local: ["", "", 40000]
    },
    expectedStatus: "exempt"
  },
  // ---- Boundary & income-spectrum cases (2026 thresholds: produce $34,324 / food $686,476) ----
  {
    name: "Boundary: homestead scale (~$5k produce)",
    assessmentYear: "2026",
    sales: {
      produce: [5000, 5000, 5000],
      food: [8000, 8000, 8000],
      local: [8000, 8000, 8000]
    },
    expectedStatus: "exempt"
  },
  {
    name: "Boundary: produce avg EXACTLY at $34,324 (must be exempt — § 112.4(a) covers only farms ABOVE the threshold)",
    assessmentYear: "2026",
    sales: {
      produce: [34324, 34324, 34324],
      food: [50000, 50000, 50000],
      local: [40000, 40000, 40000]
    },
    expectedStatus: "exempt"
  },
  {
    name: "Boundary: produce avg $1 over threshold, local majority, food under limit (qualified)",
    assessmentYear: "2026",
    sales: {
      produce: [34325, 34325, 34325],
      food: [50000, 50000, 50000],
      local: [40000, 40000, 40000]
    },
    expectedStatus: "qualified"
  },
  {
    name: "Boundary: local sales EXACTLY 50% of food (must NOT qualify — § 112.5 requires local to EXCEED other buyers)",
    assessmentYear: "2026",
    sales: {
      produce: [100000, 100000, 100000],
      food: [200000, 200000, 200000],
      local: [100000, 100000, 100000]
    },
    expectedStatus: "not_exempt"
  },
  {
    name: "Boundary: local sales 50% + $1 (qualifies)",
    assessmentYear: "2026",
    sales: {
      produce: [100000, 100000, 100000],
      food: [200000, 200000, 200000],
      local: [100001, 100001, 100001]
    },
    expectedStatus: "qualified"
  },
  {
    name: "Boundary: food avg EXACTLY at $686,476 (must NOT qualify — § 112.5 requires LESS THAN the threshold)",
    assessmentYear: "2026",
    sales: {
      produce: [100000, 100000, 100000],
      food: [686476, 686476, 686476],
      local: [500000, 500000, 500000]
    },
    expectedStatus: "not_exempt"
  },
  {
    name: "Boundary: food avg $1 under threshold with local majority (qualifies)",
    assessmentYear: "2026",
    sales: {
      produce: [100000, 100000, 100000],
      food: [686475, 686475, 686475],
      local: [500000, 500000, 500000]
    },
    expectedStatus: "qualified"
  },
  {
    name: "Income spectrum: large diversified farm, low produce ($30k avg) but $2M total food (still fully exempt — § 112.4(a) keys on produce only)",
    assessmentYear: "2026",
    sales: {
      produce: [30000, 30000, 30000],
      food: [2000000, 2000000, 2000000],
      local: [200000, 200000, 200000]
    },
    expectedStatus: "exempt"
  },
  {
    name: "Income spectrum: $2M wholesale vegetable operation (fully covered)",
    assessmentYear: "2026",
    sales: {
      produce: [1800000, 2000000, 2200000],
      food: [1800000, 2000000, 2200000],
      local: [100000, 120000, 110000]
    },
    expectedStatus: "not_exempt"
  },
  {
    name: "Income spectrum: mid-size farm just over food cap despite 90% local sales (not exempt)",
    assessmentYear: "2026",
    sales: {
      produce: [300000, 320000, 340000],
      food: [700000, 720000, 740000],
      local: [630000, 648000, 666000]
    },
    expectedStatus: "not_exempt"
  },
  // ---- Blank-vs-zero & partial-year cases (the new-farm edge the average depends on) ----
  {
    name: "Blank-vs-0 [A]: in business 3 yrs, sales only in year 1 (0s counted) -> avg produce $20k -> exempt",
    assessmentYear: "2026",
    sales: {
      produce: [60000, 0, 0],
      food: [60000, 0, 0],
      local: [60000, 0, 0]
    },
    expectedStatus: "exempt"
  },
  {
    name: "Blank-vs-0 [B]: SAME $60k but other years blank (divide by 1) -> avg produce $60k -> qualified",
    assessmentYear: "2026",
    // Identical dollars to [A]; only blank-vs-0 differs, and it flips the legal outcome.
    sales: {
      produce: [60000, "", ""],
      food: [60000, "", ""],
      local: [60000, "", ""]
    },
    expectedStatus: "qualified"
  },
  {
    name: "Partial years: in business 2 of 3 years, produce avg $35k over cap, local majority -> qualified",
    assessmentYear: "2026",
    sales: {
      produce: ["", 35000, 35000],
      food: ["", 35000, 35000],
      local: ["", 35000, 35000]
    },
    expectedStatus: "qualified"
  },
  {
    name: "In business but zero sales every year (all 0s) -> avg produce $0 -> exempt/not covered",
    assessmentYear: "2026",
    sales: {
      produce: [0, 0, 0],
      food: [0, 0, 0],
      local: [0, 0, 0]
    },
    expectedStatus: "exempt"
  },
  {
    name: "No data entered at all (all blank) -> no status calculated",
    assessmentYear: "2026",
    sales: {
      produce: ["", "", ""],
      food: ["", "", ""],
      local: ["", "", ""]
    },
    expectedStatus: "none"
  }
];

function runTest(scenario) {
  const yearData = thresholds.assessment_years[scenario.assessmentYear];
  if (!yearData) {
    throw new Error(`Year data not found for ${scenario.assessmentYear}`);
  }

  const calc = computeExemption(scenario.sales, yearData);
  const status = calc.hasInputs ? calc.status : "none";

  const pass = status === scenario.expectedStatus;
  console.log(`[\x1b[32m${pass ? 'PASS' : 'FAIL'}\x1b[0m] ${scenario.name}`);
  console.log(`      Years counted:   ${calc.activeYearsCount}`);
  console.log(`      Average Produce: $${calc.exactAvgProduce.toFixed(2)} (Display: ${calc.avgProduceDisplay} | Threshold: $${yearData.produce_threshold})`);
  console.log(`      Average Food:    $${calc.exactAvgFood.toFixed(2)} (Display: ${calc.avgFoodDisplay} | Threshold: $${yearData.total_food_threshold})`);
  console.log(`      Average Local:   $${calc.exactAvgLocal.toFixed(2)} (Display: ${calc.localPctDisplay}%)`);
  console.log(`      Calculated Status: ${status} | Expected: ${scenario.expectedStatus}\n`);
  return pass;
}

console.log("Running Farmer Persona Testing Scenarios...\n");
let allPass = true;
scenarios.forEach(s => {
  const result = runTest(s);
  if (!result) allPass = false;
});

// ---- Unit checks for boundary formatting, validation, commas, and state detection ----
console.log("Running Boundary Display, Validation & Helper Checks...\n");

function assertEqual(label, actual, expected) {
  const pass = actual === expected;
  if (!pass) allPass = false;
  console.log(`[\x1b[${pass ? '32mPASS' : '31mFAIL'}\x1b[0m] ${label}${pass ? '' : ` — got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`);
}

function assertTruthy(label, cond, detail) {
  const pass = Boolean(cond);
  if (!pass) allPass = false;
  console.log(`[\x1b[${pass ? '32mPASS' : '31mFAIL'}\x1b[0m] ${label}${pass ? '' : ` — ${detail || 'failed'}`}`);
}

const yr2026 = thresholds.assessment_years["2026"];

// 1. Boundary currency formatting (must show cents when whole-dollar rounding ties threshold)
const overByCents = computeExemption({
  produce: [34324, 34324, 34325],
  food: [50000, 50000, 50000],
  local: [40000, 40000, 40000]
}, yr2026);
assertEqual("Boundary display: $34,324.33 produce classifies as qualified", overByCents.status, "qualified");
assertEqual("Boundary display: $34,324.33 produce displays cents (not $34,324)", overByCents.avgProduceDisplay, "$34,324.33");

const underFoodByCents = computeExemption({
  produce: [100000, 100000, 100000],
  food: [686475, 686476, 686476],
  local: [500000, 500000, 500000]
}, yr2026);
assertEqual("Boundary display: $686,475.67 food classifies as qualified", underFoodByCents.status, "qualified");
assertEqual("Boundary display: $686,475.67 food displays cents (not $686,476)", underFoodByCents.avgFoodDisplay, "$686,475.67");
assertEqual("Boundary display: exact threshold stays whole dollar", formatAvgCurrency(34324, 34324), "$34,324");

// 2. Boundary QEU percentage formatting (never print "50.0%" while strictly passing or failing)
assertEqual("Boundary QEU%: 100,001 / 200,000 (50.0005%) displays >50.0", formatLocalPct(100001, 200000), ">50.0");
assertEqual("Boundary QEU%: 99,999 / 200,000 (49.9995%) displays <50.0", formatLocalPct(99999, 200000), "<50.0");
assertEqual("Boundary QEU%: exact 50% displays 50.0", formatLocalPct(100000, 200000), "50.0");
assertEqual("Boundary QEU%: 60% displays 60.0", formatLocalPct(120000, 200000), "60.0");

// 3. Row validation (partial-row blank produce, negatives, missing food, produce/local > food)
assertEqual("Validation: all blank year is valid (not in business)", validateSalesRow("", "", "", 2023), null);
assertEqual("Validation: all zeros year is valid", validateSalesRow("0", "0", "0", 2023), null);
assertTruthy("Validation: blank produce with non-blank food is blocked (prevents false exempt)", validateSalesRow("", "50000", "40000", 2025));
assertTruthy("Validation: blank produce with non-blank local is blocked", validateSalesRow("", "", "10000", 2025));
assertTruthy("Validation: negative number is blocked", validateSalesRow("-5000", "10000", "5000", 2025));
assertTruthy("Validation: bare minus sign is blocked", validateSalesRow("-", "10000", "5000", 2025));
assertTruthy("Validation: produce > food is blocked", validateSalesRow("50000", "40000", "20000", 2025));
assertTruthy("Validation: local > food is blocked", validateSalesRow("20000", "40000", "50000", 2025));
assertTruthy("Validation: produce > 0 with blank food is blocked", validateSalesRow("20000", "", "", 2025));

// 4. Number formatting (preserves leading minus and leading decimal)
assertEqual("Format commas: 1234567 -> 1,234,567", formatWithCommas("1234567"), "1,234,567");
assertEqual("Format commas: -5000 -> -5,000", formatWithCommas("-5000"), "-5,000");
assertEqual("Format commas: bare minus stays -", formatWithCommas("-"), "-");
assertEqual("Format commas: .5 -> 0.5", formatWithCommas(".5"), "0.5");
assertEqual("Format commas: . -> 0.", formatWithCommas("."), "0.");

// 5. Address state auto-detection (no false positives on street suffixes)
const codes = { CT: 1, DC: 1, LA: 1, ME: 1, OR: 1, VT: 1 };
assertEqual("State detect: '123 Maple Ct' must NOT match CT", detectStateFromAddress("123 Maple Ct", codes), null);
assertEqual("State detect: '45 Oak La' must NOT match LA", detectStateFromAddress("45 Oak La", codes), null);
assertEqual("State detect: '123 Main Rd, Anytown, ME 04000' -> ME", detectStateFromAddress("123 Main Rd, Anytown, ME 04000", codes), "ME");
assertEqual("State detect: '123 Main Rd, Portland, OR' -> OR", detectStateFromAddress("123 Main Rd, Portland, OR", codes), "OR");
assertEqual("State detect: '123 Main Rd Burlington VT 05401' -> VT", detectStateFromAddress("123 Main Rd Burlington VT 05401", codes), "VT");
assertEqual("State detect: '1600 Penn Ave, District of Columbia' -> DC", detectStateFromAddress("1600 Penn Ave, District of Columbia", codes), "DC");

console.log("");
if (allPass) {
  console.log("All farmer persona and helper tests passed successfully!");
  process.exit(0);
} else {
  console.log("Some tests failed.");
  process.exit(1);
}

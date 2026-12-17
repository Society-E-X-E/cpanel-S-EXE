const { planCountAdjustments } = require("../../scripts/import-gda-physical-count.cjs");

describe("conteo físico de GDA", () => {
  test("calcula el ajuste necesario por artículo", () => {
    const plan = planCountAdjustments({ A: 6, B: 4 }, { A: 4, B: 4 });
    expect(plan.map((row) => row.delta)).toEqual([-2, 0]);
  });

  test("rechaza artículos inexistentes", () => {
    expect(() => planCountAdjustments({ A: 1 }, { Z: 1 })).toThrow("no encontrado");
  });
});

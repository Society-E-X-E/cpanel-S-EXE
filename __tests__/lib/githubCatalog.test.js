import { validateCatalog } from "../../lib/githubCatalog";

const catalog = {
  primary: [{ title: "Security", description: "Secure platform review.", image: "/catalog/security.png" }],
  fullStack: [{ title: "Engineering", description: "Digital product development.", image: "/catalog/engineering.webp" }],
};
const images = new Set(["public/catalog/security.png", "public/catalog/engineering.webp"]);

describe("website catalog validation", () => {
  it("accepts the supported catalog and existing repository images", () => {
    expect(validateCatalog(catalog, images)).toBeNull();
  });

  it("rejects unknown categories and fields", () => {
    expect(validateCatalog({ ...catalog, extra: [] }, images)).toMatch(/únicamente/);
    expect(validateCatalog({ ...catalog, primary: [{ ...catalog.primary[0], price: 10 }] }, images)).toMatch(/servicio inválido/);
  });

  it("rejects missing repository images and unsafe image paths", () => {
    expect(validateCatalog({ ...catalog, primary: [{ ...catalog.primary[0], image: "/catalog/missing.png" }] }, images)).toMatch(/imagen existente/);
    expect(validateCatalog({ ...catalog, primary: [{ ...catalog.primary[0], image: "/catalog/../secret.png" }] }, images)).toMatch(/imagen existente/);
  });

  it("enforces non-empty bounded service lists and text", () => {
    expect(validateCatalog({ ...catalog, primary: [] }, images)).toMatch(/entre 1 y 20/);
    expect(validateCatalog({ ...catalog, primary: [{ ...catalog.primary[0], title: " " }] }, images)).toMatch(/servicio inválido/);
  });
});

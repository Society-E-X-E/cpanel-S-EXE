jest.mock("@neondatabase/serverless", () => ({
  neonConfig: {},
  Pool: jest.fn().mockImplementation(() => ({ query: jest.fn().mockResolvedValue({ rows: [] }) })),
}));
jest.mock("dotenv", () => ({ config: jest.fn() }));

import db from "../../lib/db";
import { Pool } from "@neondatabase/serverless";

test("la preview rechaza bases distintas de la rama aislada antes de abrir una conexión", async () => {
  const previousEnvironment = process.env.VERCEL_ENV;
  const previousUrl = process.env.GDA_PREVIEW_DATABASE_URL;
  process.env.VERCEL_ENV = "preview";
  process.env.GDA_PREVIEW_DATABASE_URL = "postgresql://test:test@production.example/neondb";
  try {
    await expect(db.query("SELECT 1")).rejects.toThrow("La preview GDA requiere la base aislada de pruebas.");
    expect(Pool).not.toHaveBeenCalled();
  } finally {
    if (previousEnvironment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousEnvironment;
    if (previousUrl === undefined) delete process.env.GDA_PREVIEW_DATABASE_URL;
    else process.env.GDA_PREVIEW_DATABASE_URL = previousUrl;
  }
});

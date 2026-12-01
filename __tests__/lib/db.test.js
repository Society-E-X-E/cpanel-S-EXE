const mockClientQuery = jest.fn();
const mockPoolQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock("@neondatabase/serverless", () => ({
  neonConfig: {},
  Pool: jest.fn().mockImplementation(() => ({
    connect: async () => ({ query: mockClientQuery, release: mockRelease }),
    query: mockPoolQuery,
  })),
}));
jest.mock("dotenv", () => ({ config: jest.fn() }));

import db from "../../lib/db";

it("applies the CTO migration when account security is already migrated", async () => {
  const previous = process.env.EXE_DATABASE_URL;
  process.env.EXE_DATABASE_URL = "postgresql://test";
  mockClientQuery.mockImplementation(async (sql, params) => {
    if (sql.includes("SELECT version FROM schema_migrations")) {
      return { rows: params[0] === "003_cto_roles" ? [] : [{ version: params[0] }] };
    }
    return { rows: [] };
  });
  mockPoolQuery.mockResolvedValue({ rows: [{ id: 1 }] });
  try {
    await db.migrate();
    expect(mockClientQuery.mock.calls.some(([sql, params]) =>
      sql.includes("INSERT INTO schema_migrations") && params?.[0] === "003_cto_roles",
    )).toBe(true);
    expect(mockRelease).toHaveBeenCalled();
  } finally {
    if (previous === undefined) delete process.env.EXE_DATABASE_URL;
    else process.env.EXE_DATABASE_URL = previous;
  }
});

import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import dotenv from "dotenv";
import { hash } from "bcryptjs";
import schemaStatements from "./db-schema.cjs";
import stockAgreementSnapshotMigration from "./stock-agreement-migration.cjs";
import stockOpeningPurchaseMigration from "./stock-opening-purchase-migration.cjs";
import stockWorkbookSnapshotMigration from "./stock-workbook-snapshot-migration.cjs";
import stockGoogleSnapshotMigration from "./stock-google-snapshot-migration.cjs";

dotenv.config();

neonConfig.webSocketConstructor = ws;

const accountSecurityMigration = [
  "ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS first_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS last_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS email_verified_at TEXT",
  "ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0",
  `CREATE TABLE IF NOT EXISTS email_otp_challenges (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('email_verification', 'password_reset')),
    email_snapshot TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    request_ip_hash TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ
  )`,
  "CREATE INDEX IF NOT EXISTS email_otp_challenges_user_purpose_idx ON email_otp_challenges (user_id, purpose, created_at DESC)",
  `CREATE TABLE IF NOT EXISTS email_otp_rate_limits (
    scope_key TEXT PRIMARY KEY,
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS email_otp_rate_limits_window_started_idx ON email_otp_rate_limits (window_started_at)",
  "CREATE UNIQUE INDEX IF NOT EXISTS staff_users_verified_email_lower_unique ON staff_users (lower(email)) WHERE email_verified_at IS NOT NULL AND email <> ''",
];

export const ctoMigration = [
  `DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM staff_users)
      AND NOT EXISTS (SELECT 1 FROM staff_users WHERE lower(username) = 'ahidroidev' AND role = 'owner')
    THEN RAISE EXCEPTION 'CTO migration requires ahidroidev to be the existing owner'; END IF;
    IF EXISTS (SELECT 1 FROM staff_users)
      AND NOT EXISTS (SELECT 1 FROM staff_users WHERE lower(username) = 'oscar18')
    THEN RAISE EXCEPTION 'CTO migration requires the existing oscar18 account'; END IF;
  END $$`,
  `CREATE TABLE cto_basic_assignment (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    user_id INTEGER NOT NULL UNIQUE REFERENCES staff_users(id) ON DELETE CASCADE
  )`,
  `INSERT INTO cto_basic_assignment (user_id)
    SELECT id FROM staff_users WHERE lower(username) = 'oscar18'`,
  `UPDATE staff_users SET role = 'cto'
    WHERE id = (SELECT user_id FROM cto_basic_assignment WHERE singleton)`,
  "CREATE UNIQUE INDEX staff_users_single_owner ON staff_users (role) WHERE role = 'owner'",
  "CREATE UNIQUE INDEX staff_users_single_cto ON staff_users (role) WHERE role = 'cto'",
];

export const projectMigration = [
  `CREATE TABLE projects (
    id SERIAL PRIMARY KEY,
    system_key TEXT UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, user_id)
  )`,
  `CREATE TABLE project_notes (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE project_messages (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    author_id INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE project_documents (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    uploaded_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    file_name TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    size_bytes BIGINT,
    version_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'ready')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  "CREATE INDEX project_notes_project_idx ON project_notes (project_id, updated_at DESC)",
  "CREATE INDEX project_messages_project_idx ON project_messages (project_id, id DESC)",
  `INSERT INTO projects (system_key, name, description) VALUES
    ('society-otp-x', 'Society . E X E y OTP-X', 'Sitio principal y proyecto OTP-X.'),
    ('gda-stationery', 'GDA - Stationery', 'Espacio privado para organizar el proyecto.')`,
];

export const projectPhotoMigration = [
  "ALTER TABLE projects ADD COLUMN photo_data BYTEA",
  "ALTER TABLE projects ADD COLUMN photo_type TEXT",
  "ALTER TABLE projects ADD COLUMN photo_updated_at TIMESTAMPTZ",
];

export const whatsappCampaignMigration = [
  "ALTER TABLE projects ADD COLUMN whatsapp_campaigns_enabled BOOLEAN NOT NULL DEFAULT FALSE",
  `CREATE TABLE whatsapp_campaigns (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    reply_text TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE whatsapp_campaign_links (
    id UUID PRIMARY KEY,
    campaign_id UUID NOT NULL REFERENCES whatsapp_campaigns(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    phone TEXT NOT NULL,
    prefilled_text TEXT NOT NULL,
    marker TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  "CREATE INDEX whatsapp_campaigns_project_idx ON whatsapp_campaigns (project_id, updated_at DESC)",
  "CREATE INDEX whatsapp_campaign_links_campaign_idx ON whatsapp_campaign_links (campaign_id, created_at)",
];

export const whatsappWebhookMigration = [
  `CREATE TABLE whatsapp_marker_counters (
    prefix TEXT PRIMARY KEY,
    last_value INTEGER NOT NULL
  )`,
  `CREATE TABLE whatsapp_inbound_messages (
    message_id TEXT PRIMARY KEY,
    link_id UUID NOT NULL REFERENCES whatsapp_campaign_links(id) ON DELETE CASCADE,
    campaign_id UUID NOT NULL REFERENCES whatsapp_campaigns(id) ON DELETE CASCADE,
    sender_hash TEXT NOT NULL,
    first_for_campaign BOOLEAN NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  "CREATE INDEX whatsapp_inbound_campaign_idx ON whatsapp_inbound_messages (campaign_id, sender_hash)",
];

export const stockMigration = [
  "ALTER TABLE projects ADD COLUMN stock_enabled BOOLEAN NOT NULL DEFAULT FALSE",
  `CREATE TABLE stock_access (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, user_id)
  )`,
  `CREATE TABLE stock_items (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('Producto', 'Servicio')),
    category TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT '',
    price NUMERIC(14,2),
    initial_cost NUMERIC(14,4),
    initial_stock NUMERIC(14,3) NOT NULL DEFAULT 0,
    min_stock NUMERIC(14,3),
    legacy_code TEXT NOT NULL DEFAULT '',
    invoice_ref TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, code),
    UNIQUE (project_id, name)
  )`,
  `CREATE TABLE stock_sales (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
    sold_at DATE NOT NULL,
    quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
    special_price BOOLEAN NOT NULL DEFAULT FALSE,
    discount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
    payment_method TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at TIMESTAMPTZ,
    voided_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    void_reason TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE stock_purchases (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
    purchased_at DATE NOT NULL,
    quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
    total_cost NUMERIC(14,2) NOT NULL CHECK (total_cost >= 0),
    supplier TEXT NOT NULL DEFAULT '',
    payment_method TEXT NOT NULL,
    invoice TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at TIMESTAMPTZ,
    voided_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    void_reason TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE stock_adjustments (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
    adjusted_at DATE NOT NULL,
    quantity NUMERIC(14,3) NOT NULL CHECK (quantity <> 0),
    reason TEXT NOT NULL,
    created_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE stock_audit (
    id BIGSERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    detail JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  "CREATE INDEX stock_sales_project_date_idx ON stock_sales (project_id, sold_at DESC)",
  "CREATE INDEX stock_sales_item_idx ON stock_sales (item_id)",
  "CREATE INDEX stock_purchases_project_date_idx ON stock_purchases (project_id, purchased_at DESC)",
  "CREATE INDEX stock_purchases_item_idx ON stock_purchases (item_id)",
  "CREATE INDEX stock_adjustments_item_idx ON stock_adjustments (item_id)",
  "CREATE INDEX stock_audit_project_idx ON stock_audit (project_id, id DESC)",
  "UPDATE projects SET stock_enabled = TRUE WHERE system_key = 'gda-stationery'",
];

export const stockInvestmentMigration = [
  `CREATE TABLE stock_investments (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    invested_at DATE NOT NULL,
    investor TEXT NOT NULL,
    contribution_type TEXT NOT NULL,
    concept TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    revision INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, source_row)
  )`,
  `CREATE TABLE stock_office_supplies (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    quantity NUMERIC(14,3),
    unit_cost NUMERIC(14,4),
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    UNIQUE (project_id, source_row)
  )`,
  "CREATE INDEX stock_investments_project_date_idx ON stock_investments (project_id, invested_at DESC)",
];

export const stockLedgerMigration = [
  `CREATE TABLE stock_agreements (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    item_id UUID NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
    quantity NUMERIC(14,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
    total_agreed NUMERIC(14,2) NOT NULL CHECK (total_agreed >= 0),
    holder TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, code)
  )`,
  `CREATE TABLE stock_payments (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agreement_id UUID NOT NULL REFERENCES stock_agreements(id) ON DELETE RESTRICT,
    paid_at DATE NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    payment_method TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at TIMESTAMPTZ,
    UNIQUE (project_id, source_row)
  )`,
  `CREATE TABLE stock_expenses (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    spent_at DATE NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
    payment_method TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at TIMESTAMPTZ,
    UNIQUE (project_id, source_row)
  )`,
  `CREATE TABLE stock_cash_movements (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    moved_at DATE NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('Ingreso', 'Egreso')),
    concept TEXT NOT NULL,
    payment_method TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at TIMESTAMPTZ,
    UNIQUE (project_id, source_row)
  )`,
  `CREATE TABLE stock_cash_transfers (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    cash_movement_id UUID REFERENCES stock_cash_movements(id) ON DELETE RESTRICT,
    withdrawn_at DATE NOT NULL,
    confirmed_at DATE,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    reference TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Pendiente', 'Completado')),
    source_row INTEGER NOT NULL,
    UNIQUE (project_id, source_row)
  )`,
  `CREATE TABLE stock_cash_closings (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    closed_at DATE NOT NULL,
    counted_cash NUMERIC(14,2),
    expected_cash NUMERIC(14,2),
    difference NUMERIC(14,2),
    result TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    UNIQUE (project_id, closed_at)
  )`,
  `CREATE TABLE stock_cash_settings (
    project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    opening_date DATE NOT NULL,
    opening_balances JSONB NOT NULL DEFAULT '{}',
    cash_base NUMERIC(14,2) NOT NULL DEFAULT 0,
    cash_cap NUMERIC(14,2)
  )`,
  `CREATE TABLE stock_hook_usage (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    used_at DATE NOT NULL,
    reason TEXT NOT NULL,
    quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
    note TEXT NOT NULL DEFAULT '',
    source_row INTEGER,
    UNIQUE (project_id, source_row)
  )`,
  `CREATE TABLE stock_reference_sheets (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sheet TEXT NOT NULL,
    row_number INTEGER NOT NULL,
    cells JSONB NOT NULL,
    PRIMARY KEY (project_id, sheet, row_number)
  )`,
  `CREATE TABLE stock_historical_sales (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    origin TEXT NOT NULL CHECK (origin IN ('sheet', 'agreement')),
    source_row INTEGER NOT NULL,
    sold_at DATE NOT NULL,
    item_name TEXT NOT NULL,
    quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
    discount NUMERIC(14,2) NOT NULL CHECK (discount >= 0),
    payment_method TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source_cells JSONB NOT NULL,
    PRIMARY KEY (project_id, origin, source_row)
  )`,
  "CREATE INDEX stock_historical_sales_date_idx ON stock_historical_sales (project_id, sold_at DESC)",
  "ALTER TABLE stock_sales ADD COLUMN source_row INTEGER",
  "ALTER TABLE stock_sales ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'",
  "ALTER TABLE stock_purchases ADD COLUMN source_row INTEGER",
  "CREATE UNIQUE INDEX stock_sales_source_row_idx ON stock_sales (project_id, origin, source_row) WHERE source_row IS NOT NULL",
  "CREATE UNIQUE INDEX stock_purchases_source_row_idx ON stock_purchases (project_id, source_row) WHERE source_row IS NOT NULL",
  "CREATE INDEX stock_payments_agreement_idx ON stock_payments (agreement_id)",
  "CREATE INDEX stock_expenses_project_date_idx ON stock_expenses (project_id, spent_at DESC)",
  "CREATE INDEX stock_cash_project_date_idx ON stock_cash_movements (project_id, moved_at DESC)",
];

let pool;
let migrationPromise;
let ownerBootstrapPromise;

function getPool() {
  const connectionString = process.env.VERCEL_ENV === "preview"
    ? process.env.GDA_PREVIEW_DATABASE_URL
    : process.env.EXE_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(process.env.VERCEL_ENV === "preview"
      ? "La preview GDA requiere la conexión aislada de pruebas."
      : "EXE_DATABASE_URL or DATABASE_URL must be configured to use the PostgreSQL database.");
  }
  if (process.env.VERCEL_ENV === "preview") {
    const url = new URL(connectionString);
    if (!["ep-curly-lab-bas530wo.c-8.eu-central-1.aws.neon.tech", "ep-curly-lab-bas530wo-pooler.c-8.eu-central-1.aws.neon.tech"].includes(url.hostname) || url.pathname !== "/neondb") {
      throw new Error("La preview GDA requiere la base aislada de pruebas.");
    }
  }
  if (!pool) {
    pool = new Pool({
      connectionString,
      max: 1,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 10000,
    });
  }
  return pool;
}

async function migrateSchema() {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      let client;
      try {
        client = await getPool().connect();
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
        await client.query(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL
          )
        `);
        const { rows } = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["001_initial"],
        );
        if (rows.length === 0) {
          for (const statement of schemaStatements) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["001_initial", new Date().toISOString()],
          );
        }
        const securityMigration = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["002_account_security"],
        );
        if (securityMigration.rows.length === 0) {
          for (const statement of accountSecurityMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["002_account_security", new Date().toISOString()],
          );
        }
        const roleMigration = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["003_cto_roles"],
        );
        if (roleMigration.rows.length === 0) {
          for (const statement of ctoMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["003_cto_roles", new Date().toISOString()],
          );
        }
        const projectsMigration = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["004_projects"],
        );
        if (projectsMigration.rows.length === 0) {
          for (const statement of projectMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["004_projects", new Date().toISOString()],
          );
        }
        const photoMigration = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["005_project_photos"],
        );
        if (photoMigration.rows.length === 0) {
          for (const statement of projectPhotoMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["005_project_photos", new Date().toISOString()],
          );
        }
        const whatsappMigration = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["006_whatsapp_campaigns"],
        );
        if (whatsappMigration.rows.length === 0) {
          for (const statement of whatsappCampaignMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["006_whatsapp_campaigns", new Date().toISOString()],
          );
        }
        const webhookMigration = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["007_whatsapp_webhook"],
        );
        if (webhookMigration.rows.length === 0) {
          for (const statement of whatsappWebhookMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["007_whatsapp_webhook", new Date().toISOString()],
          );
        }
        const stockSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["008_gda_stock"],
        );
        if (stockSchema.rows.length === 0) {
          for (const statement of stockMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["008_gda_stock", new Date().toISOString()],
          );
        }
        const investmentSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["009_gda_investments"],
        );
        if (investmentSchema.rows.length === 0) {
          for (const statement of stockInvestmentMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["009_gda_investments", new Date().toISOString()],
          );
        }
        const ledgerSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["010_gda_ledger"],
        );
        if (ledgerSchema.rows.length === 0) {
          for (const statement of stockLedgerMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["010_gda_ledger", new Date().toISOString()],
          );
        }
        const agreementSnapshotSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["011_gda_agreement_snapshot"],
        );
        if (agreementSnapshotSchema.rows.length === 0) {
          for (const statement of stockAgreementSnapshotMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["011_gda_agreement_snapshot", new Date().toISOString()],
          );
        }
        const openingPurchaseSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["012_gda_opening_purchase"],
        );
        if (openingPurchaseSchema.rows.length === 0) {
          for (const statement of stockOpeningPurchaseMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["012_gda_opening_purchase", new Date().toISOString()],
          );
        }
        const workbookSnapshotSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["013_gda_workbook_snapshot"],
        );
        if (workbookSnapshotSchema.rows.length === 0) {
          for (const statement of stockWorkbookSnapshotMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["013_gda_workbook_snapshot", new Date().toISOString()],
          );
        }
        const googleSnapshotSchema = await client.query(
          "SELECT version FROM schema_migrations WHERE version = $1",
          ["014_gda_google_snapshot"],
        );
        if (googleSnapshotSchema.rows.length === 0) {
          for (const statement of stockGoogleSnapshotMigration) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
            ["014_gda_google_snapshot", new Date().toISOString()],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        migrationPromise = undefined;
        if (client) {
          try {
            await client.query("ROLLBACK");
          } catch (rollbackError) {
            console.error("PostgreSQL schema migration rollback failed:", rollbackError);
          }
        }
        throw error;
      } finally {
        client?.release();
      }
    })();
  }
  return migrationPromise;
}

async function bootstrapOwner() {
  if (!ownerBootstrapPromise) {
    ownerBootstrapPromise = (async () => {
      const ownerUsername = process.env.OWNER_USERNAME?.trim();
      const ownerPassword = process.env.OWNER_PASSWORD;
      const { rows } = await getPool().query(
        "SELECT id FROM staff_users WHERE role = $1 LIMIT 1",
        ["owner"],
      );
      if (rows.length || (!ownerUsername && !ownerPassword)) return;
      if (
        !ownerUsername || ownerUsername.toLowerCase() !== "ahidroidev" ||
        !/^[\p{L}\p{N}._-]{3,32}$/u.test(ownerUsername) ||
        typeof ownerPassword !== "string" ||
        ownerPassword.length < 12 ||
        ownerPassword.length > 128
      ) {
        throw new Error("Configure OWNER_USERNAME as ahidroidev and an OWNER_PASSWORD of 12-128 characters to create the first Owner.");
      }

      const passwordHash = await hash(ownerPassword, 12);
      await getPool().query(`
        INSERT INTO staff_users (username, password_hash, role, email, created_at)
        VALUES ($1, $2, 'owner', $3, $4)
        ON CONFLICT DO NOTHING
      `, [
        ownerUsername,
        passwordHash,
        process.env.OWNER_EMAIL?.trim() || "",
        new Date().toISOString(),
      ]);
    })().catch((error) => {
      ownerBootstrapPromise = undefined;
      throw error;
    });
  }
  return ownerBootstrapPromise;
}

const db = {
  async query(text, params = []) {
    return getPool().query(text, params);
  },
  async transaction(work) {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("No se pudo revertir la transacción:", rollbackError.message);
      }
      throw error;
    } finally {
      client.release();
    }
  },
  async migrate() {
    await migrateSchema();
    await bootstrapOwner();
  },
};

export default db;

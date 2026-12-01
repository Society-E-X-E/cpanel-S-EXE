# PostgreSQL deployment

The dashboard uses Neon PostgreSQL in production. Configure `EXE_DATABASE_URL` with the pooled Neon connection string in Vercel and in the local environment used to run the import. `DATABASE_URL` is also accepted as a fallback. Keep the existing `OAUTH_TOKEN_ENCRYPTION_KEY` unchanged so stored provider tokens remain decryptable.

## Import the existing local database

1. Back up `data/app.db` securely. It contains password hashes and encrypted OAuth tokens.
2. Set `EXE_DATABASE_URL` locally without committing it. The importer loads `.env.local` automatically.
3. Run `npm run db:migrate:sqlite` before deploying or opening the dashboard against the new database.

The importer copies team accounts and linked social identities in one PostgreSQL transaction. It intentionally skips short-lived OAuth authorization transactions. It refuses to import into a database that already contains team accounts or social connections; investigate and resolve that condition rather than deleting production data.

After the import succeeds, configure the same `EXE_DATABASE_URL` and `OAUTH_TOKEN_ENCRYPTION_KEY` in Vercel. The application applies its versioned schema migration on first database use. Keep the SQLite file as a protected backup until login, profiles, roles, and OAuth connections have been verified in production.

If starting with an empty database instead, configure `OWNER_USERNAME=ahidroidev` and `OWNER_PASSWORD` in Vercel to create the initial full-access CTO account. The password must be 12–128 characters.

## CTO role migration

Migration `003_cto_roles` runs automatically on first database use. On a populated database it requires `ahidroidev` to already be the Owner and `oscar18` to exist; back up the database and verify both accounts before deployment. It changes Oscar's role to CTO and binds the basic CTO slot to his immutable account ID. The migration fails rather than guessing if either account is missing or multiple accounts already hold a CTO role.

Only the full-access CTO may assign the basic CTO role, and only to the bound account. The basic CTO may manage lower ranks but cannot assign CTO or change or delete the full-access CTO. Renaming an account does not transfer its privileges. Deleting the bound account removes its binding; re-creating it requires the administrator procedure below.

For a new empty database, the initial migration has no Oscar account to bind. After creating and verifying his `oscar18` account through the panel, a database administrator must run the following once. Do not use it to replace an existing binding:

```sql
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM staff_users WHERE lower(username) = 'oscar18') THEN
    RAISE EXCEPTION 'The verified oscar18 account must exist first';
  END IF;
  INSERT INTO cto_basic_assignment (user_id)
    SELECT id FROM staff_users WHERE lower(username) = 'oscar18';
  UPDATE staff_users SET role = 'cto'
    WHERE id = (SELECT user_id FROM cto_basic_assignment WHERE singleton);
END $$;
```

## Proyectos y documentos

La migración `004_projects` crea los proyectos privados «Society . E X E y OTP-X» y «GDA - Stationery». CEO y CTO pueden crear y acceder a todos los proyectos; los demás miembros solo acceden cuando se les concede membresía. Un administrador con acceso puede modificar los datos y las membresías del proyecto. Los miembros pueden crear y editar apuntes y escribir mensajes. La conversación muestra los últimos 100 mensajes y se actualiza periódicamente. Si dos personas editan el mismo apunte, la segunda debe copiar sus cambios y recargar antes de volver a guardar.

Para habilitar documentos, configura `PROJECT_DOCUMENTS_BUCKET` y `AWS_REGION` en el servidor. El bucket debe ser privado, bloquear acceso público y tener **versionado habilitado**; usa cifrado del lado de S3. La identidad AWS utilizada por el dashboard necesita `s3:PutObject` para el prefijo `projects/`, y `s3:GetObject` y `s3:GetObjectVersion` para comprobar y descargar los objetos. Si se usa KMS, concede también los permisos de clave correspondientes. El proyecto reutiliza la configuración de credenciales de AWS existente, incluido `AWS_ROLE_ARN` cuando se usa OIDC de Vercel.

Configura CORS en el bucket para permitir `POST` desde el origen exacto del dashboard, por ejemplo `https://dashboard.society-exe.site` (y los orígenes de desarrollo autorizados). No uses un origen comodín. El navegador sube directamente a S3 mediante una autorización temporal limitada a 50 MiB; el servidor verifica el tamaño y fija la versión del objeto antes de habilitar la descarga. Las descargas son enlaces temporales válidos durante 60 segundos: revocar acceso impide emitir enlaces nuevos, pero no invalida los ya emitidos hasta que caduquen.

Se permiten todos los tipos de archivo y **no hay análisis de malware**. Los archivos se descargan como adjuntos; trata los documentos recibidos como contenido no confiable. Las subidas interrumpidas o no confirmadas pueden dejar objetos y registros pendientes: establece una política operativa de limpieza y revisa sus implicaciones para las versiones anteriores antes de configurar reglas de ciclo de vida. No borres versiones usadas por documentos publicados.

La analítica usa `VERCEL_WEB_ANALYTICS_PROJECT_ID` y el secreto de servidor `VERCEL_WEB_ANALYTICS_TOKEN`. Crea el token con alcance exclusivo al proyecto de la web y establece una caducidad y un proceso de rotación: Vercel concede al token los permisos del usuario en ese proyecto, no solo lectura. El panel consulta visitantes y vistas de producción de los últimos siete días y muestra el intervalo realmente devuelto por Vercel. Si la consulta falla, muestra un error en vez de cifras simuladas.

La edición del catálogo usa `GITHUB_CATALOG_APP_ID`, `GITHUB_CATALOG_INSTALLATION_ID` y el secreto `GITHUB_CATALOG_PRIVATE_KEY` en el entorno de producción del dashboard. La GitHub App debe estar instalada únicamente en `Society-E-X-E/web-society-exe` con acceso de lectura/escritura a contenidos y pull requests. El servidor valida el catálogo, limita las imágenes a archivos existentes en `public/catalog`, revalida el acceso al proyecto y crea una rama nueva y un pull request hacia `main`; nunca modifica directamente `main`. Los cambios públicos requieren revisión y fusión del PR. Configura `APP_BASE_URL` con el origen exacto del dashboard para que la API pueda rechazar solicitudes de escritura de otros orígenes.

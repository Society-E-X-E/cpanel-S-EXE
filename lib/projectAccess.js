// El stock es más restringido que el proyecto: solo el Owner y la lista explícita.
export const stockAccessSql = `(p.stock_enabled AND EXISTS (
  SELECT 1 FROM staff_users AS stock_actor
  WHERE stock_actor.id = $2 AND (
    stock_actor.role = 'owner'
    OR EXISTS (SELECT 1 FROM stock_access WHERE project_id = p.id AND user_id = stock_actor.id)
  )
))`;

export const projectAccessSql = `EXISTS (
  SELECT 1 FROM staff_users AS actor
  WHERE actor.id = $2 AND (
    actor.role IN ('owner', 'cto', 'ceo')
    OR EXISTS (SELECT 1 FROM project_members WHERE project_id = p.id AND user_id = actor.id)
  )
)`;

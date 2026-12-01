export const projectAccessSql = `EXISTS (
  SELECT 1 FROM staff_users AS actor
  WHERE actor.id = $2 AND (
    actor.role IN ('owner', 'cto', 'ceo')
    OR EXISTS (SELECT 1 FROM project_members WHERE project_id = p.id AND user_id = actor.id)
  )
)`;

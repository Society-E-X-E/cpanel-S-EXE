"use client";

import { useCallback, useEffect, useState } from "react";

export default function useProjectData(projectId) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    const response = await fetch(`/api/admin/projects?id=${encodeURIComponent(projectId)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "No se pudo cargar el proyecto.");
    setData(result);
    return result;
  }, [projectId]);

  useEffect(() => {
    let active = true;
    reload().catch((failure) => { if (active) setError(failure.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reload]);

  return { data, loading, error, setError, reload };
}

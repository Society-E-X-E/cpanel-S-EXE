"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { canCreateProjects, ROLE_LABELS } from "../../lib/panelAuth";
import Footer from "./Footer";

const WorkspaceContext = createContext({ projects: [], reloadProjects: async () => {} });

export function useWorkspaceProjects() {
  return useContext(WorkspaceContext);
}

export function ProjectAvatar({ project, className = "project-logo" }) {
  const photo = project.photo_version
    ? `/api/admin/project-photo?projectId=${project.id}&v=${project.photo_version}` : null;
  return (
    <span className={className}>
      {photo ? <img src={photo} alt="" /> : project.system_key === "society-otp-x"
        ? <img src="/assets/images/isotipo/logo-mark-transparent-light-ink.svg" alt="" />
        : initials(project.name)}
    </span>
  );
}

function initials(username) {
  return String(username || "S").slice(0, 2).toUpperCase();
}

function UserAvatar({ user, className = "avatar" }) {
  return (
    <div className={className}>
      {user?.avatarUrl
        ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" />
        : initials(user?.username)}
    </div>
  );
}

export default function WorkspaceShell({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState([]);

  const reloadProjects = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/projects");
      if (response.ok) setProjects((await response.json()).projects);
    } catch (error) {
      console.error("Project list failed:", error);
    }
  }, []);

  useEffect(() => {
    if (user) reloadProjects();
  }, [user, reloadProjects]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/me")
      .then(async (response) => {
        if (!response.ok) {
          router.replace("/");
          return null;
        }
        return response.json();
      })
      .then((data) => {
        if (!cancelled && data?.user) setUser(data.user);
      })
      .catch((error) => {
        console.error("Session check failed:", error);
        if (!cancelled) router.replace("/");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [router]);

  useEffect(() => {
    if (!user) return;
    if (user.mustChangePassword && pathname !== "/change-password") {
      router.replace("/change-password");
    }
  }, [pathname, router, user]);

  async function logout() {
    try {
      const response = await fetch("/api/admin/logout", { method: "POST" });
      if (!response.ok) throw new Error("Could not close the session");
      router.replace("/");
    } catch (error) {
      console.error("Logout failed:", error);
    }
  }

  if (loading) return <main className="loading-view">Preparando tu espacio de trabajo...</main>;
  if (!user) return null;

  const navItems = [
    { href: "/dashboard", label: "Dashboard", icon: "fa-solid fa-chart-pie" },
  ];
  const pageLabels = { "/profile": "Mi perfil", "/team": "Equipo", "/projects/new": "Nuevo proyecto" };
  const currentProject = projects.find((item) => pathname === `/projects/${item.id}` || pathname.startsWith(`/projects/${item.id}/`));

  return (
    <WorkspaceContext.Provider value={{ projects, reloadProjects }}>
    <div className="workspace">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Link href="/dashboard" aria-label="Society . E X E: dashboard">
            <img className="sidebar-wordmark" src="/assets/images/wordmark/logo-wordmark-for-dark-backgrounds.svg" alt="" />
            <img className="sidebar-isotipo" src="/assets/images/isotipo/logo-mark-transparent-light-ink.svg" alt="" />
          </Link>
        </div>
        <nav className="sidebar-nav" aria-label="Navegación principal">
          <p className="sidebar-label">Workspace</p>
          {navItems.map((item) => (
            <Link
              className={`nav-link${pathname === item.href ? " active" : ""}`}
              href={item.href}
              key={item.href}
              aria-label={item.label}
            >
              <i className={item.icon} aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          ))}
          <p className="sidebar-label sidebar-label-projects">Proyectos</p>
          {projects.map((project) => (
            <Link
              className={`nav-link nav-project${currentProject?.id === project.id ? " active" : ""}`}
              href={`/projects/${project.id}`}
              key={project.id}
              aria-label={project.name}
            >
              <ProjectAvatar project={project} className="nav-project-avatar" />
              <span>{project.name}</span>
            </Link>
          ))}
          {canCreateProjects(user.role) && (
            <Link className={`nav-link${pathname === "/projects/new" ? " active" : ""}`} href="/projects/new">
              <i className="fa-solid fa-plus" aria-hidden="true" />
              <span>Nuevo proyecto</span>
            </Link>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <UserAvatar user={user} />
            <div className="profile-mini">
              <strong>{user.username}</strong>
              <span>{ROLE_LABELS[user.role]}</span>
            </div>
          </div>
          <details className="settings-menu">
            <summary className="button-secondary settings-toggle" aria-label="Configuración">
              <i className="fa-solid fa-gear" aria-hidden="true" />
              <span>Configuración</span>
            </summary>
            <div className="settings-popover">
              <div className="settings-user">
                <strong>{user.username}</strong>
                <span>{ROLE_LABELS[user.role]}</span>
              </div>
              <a href="/profile">Ver mi perfil</a>
              <a href="/profile?edit=1">Ajustes del perfil</a>
              <Link href="/team">Ajustes del equipo</Link>
            </div>
          </details>
          <button className="button-secondary logout-button" type="button" onClick={logout} aria-label="Cerrar sesión">
            <i className="fa-solid fa-arrow-right-from-bracket" aria-hidden="true" />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </aside>
      <div className="workspace-main">
        <header className="topbar">
          <span className="topbar-crumb">Society . E X E <span aria-hidden="true">/</span> {navItems.find((item) => item.href === pathname)?.label || pageLabels[pathname] || currentProject?.name || (pathname.startsWith("/projects/") ? "Proyecto" : "Workspace")}</span>
          <span className="topbar-user">{ROLE_LABELS[user.role]}</span>
        </header>
        <main className="content">{typeof children === "function" ? children(user) : children}</main>
        <Footer />
      </div>
    </div>
    </WorkspaceContext.Provider>
  );
}

export { UserAvatar };

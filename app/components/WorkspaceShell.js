"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ROLE_LABELS } from "../../lib/panelAuth";
import Footer from "./Footer";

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
  const pageLabels = { "/profile": "Mi perfil", "/team": "Equipo" };

  return (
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
          <span className="topbar-crumb">Society . E X E <span aria-hidden="true">/</span> {navItems.find((item) => item.href === pathname)?.label || pageLabels[pathname] || (pathname.startsWith("/projects/") ? "Proyecto" : "Workspace")}</span>
          <span className="topbar-user">{ROLE_LABELS[user.role]}</span>
        </header>
        <main className="content">{typeof children === "function" ? children(user) : children}</main>
        <Footer />
      </div>
    </div>
  );
}

export { UserAvatar };

import { useEffect, useState } from "react";
import {
  CalendarClock,
  FileInput,
  FileText,
  LayoutDashboard,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from "lucide-react";
import { NavLink } from "react-router-dom";
import { useAuth } from "@/auth/useAuth";
import { initialsOf } from "@/auth/session";
import { PATHS } from "@/constants/paths";

const itemClass = ({ isActive }: { isActive: boolean }) => (isActive ? "nav-item active" : "nav-item");

const SIDEBAR_KEY = "extractiq-sidebar";

export const AppSidebar = () => {
  const { user } = useAuth();
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches) {
      return true;
    }
    return localStorage.getItem(SIDEBAR_KEY) === "collapsed";
  });

  useEffect(() => {
    const media = window.matchMedia("(max-width: 820px)");
    const sync = () => {
      if (media.matches) setCollapsed(true);
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (window.matchMedia("(max-width: 820px)").matches) return;
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "expanded");
  }, [collapsed]);

  const displayName = user?.name || "Account";
  const displayHint = user?.email || "View profile";

  return (
    <aside className={collapsed ? "sidebar collapsed" : "sidebar"} aria-label="Main">
      <div className="sidebar-head">
        <NavLink to="/" className="sidebar-brand" data-tip="ExtractIQ" aria-label="ExtractIQ home">
          <span className="sidebar-mark" aria-hidden="true">
            EQ
          </span>
          <span className="sidebar-brand-name">ExtractIQ</span>
        </NavLink>
        <button
          type="button"
          className="sidebar-toggle"
          data-tip={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          onClick={() => setCollapsed((open) => !open)}
        >
          {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
        </button>
      </div>

      <div className="sidebar-body">
        <p className="sidebar-kicker">Workspace</p>
        <nav className="sidebar-nav" aria-label="Pages">
          <NavLink to={PATHS.DASHBOARD} className={itemClass} data-tip="Dashboard">
            <LayoutDashboard aria-hidden="true" />
            <span>Dashboard</span>
          </NavLink>
          <NavLink to={PATHS.HOME} end className={itemClass} data-tip="Extract and ingest">
            <FileInput aria-hidden="true" />
            <span>Extract and ingest</span>
          </NavLink>
          <NavLink to={PATHS.TEMPLATES} className={itemClass} data-tip="Templates">
            <List aria-hidden="true" />
            <span>Templates</span>
          </NavLink>
          <NavLink to={PATHS.DOCUMENTS} className={itemClass} data-tip="Documents">
            <FileText aria-hidden="true" />
            <span>Documents</span>
          </NavLink>
          <NavLink to={PATHS.TASKS} className={itemClass} data-tip="Tasks">
            <CalendarClock aria-hidden="true" />
            <span>Tasks</span>
          </NavLink>
        </nav>
      </div>

      <div className="sidebar-foot">
        <NavLink
          to={PATHS.SETTINGS}
          className={({ isActive }) => (isActive ? "nav-item active" : "nav-item")}
          data-tip="Settings"
        >
          <Settings aria-hidden="true" />
          <span>Settings</span>
        </NavLink>
        <NavLink to={PATHS.PROFILE} className="sidebar-account" data-tip="Profile" aria-label="Open profile">
          <span className="sidebar-avatar" aria-hidden="true">
            {initialsOf(displayName)}
          </span>
          <span className="sidebar-account-copy">
            <strong>{displayName}</strong>
            <span>{displayHint}</span>
          </span>
        </NavLink>
      </div>
    </aside>
  );
};

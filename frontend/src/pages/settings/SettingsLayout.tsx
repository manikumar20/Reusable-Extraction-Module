import { NavLink, Outlet } from "react-router-dom";
import { PATHS } from "@/constants/paths";

export const SettingsLayout = () => (
  <section className="settings-page">
    <header className="settings-page-head">
      <div>
        <h1>Settings</h1>
        <p>Manage account preferences and cloud configurations.</p>
      </div>
    </header>

    <div className="settings-shell">
      <nav className="settings-nav" aria-label="Settings">
        <NavLink
          to={PATHS.SETTINGS_CONFIGURATIONS}
          className={({ isActive }) => (isActive ? "settings-nav-item active" : "settings-nav-item")}
        >
          Configurations
        </NavLink>
      </nav>
      <div className="settings-content">
        <Outlet />
      </div>
    </div>
  </section>
);

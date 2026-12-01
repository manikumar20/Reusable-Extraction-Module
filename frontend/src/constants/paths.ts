export const PATHS = {
  HOME: "/",
  LOGIN: "/login",
  DASHBOARD: "/dashboard",
  TASKS: "/tasks",
  TEMPLATES: "/templates",
  TEMPLATE_NEW: "/templates/new",
  TEMPLATE_EDIT: "/templates/:id/edit",
  DOCUMENTS: "/documents",
  PROFILE: "/profile",
  SETTINGS: "/settings",
  SETTINGS_CONFIGURATIONS: "/settings/configurations",
} as const;

export const templateEditPath = (id: string) => `/templates/${id}/edit`;

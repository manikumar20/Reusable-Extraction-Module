import { useLayoutEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { PageTransitionLoader } from "@/components/layout/PageTransitionLoader";

const TRANSITION_MS = 900;

export const AppLayout = () => {
  const location = useLocation();
  const [loading, setLoading] = useState(false);
  const ready = useRef(false);
  const previousPath = useRef(location.pathname);
  const timerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!ready.current) {
      ready.current = true;
      previousPath.current = location.pathname;
      return;
    }

    if (location.pathname === previousPath.current) return;
    previousPath.current = location.pathname;
    setLoading(true);

    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setLoading(false);
      timerRef.current = null;
    }, TRANSITION_MS);

    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [location.pathname]);

  return (
    <div className="shell">
      <AppSidebar />
      <div className={loading ? "workspace is-page-loading" : "workspace"}>
        <PageTransitionLoader visible={loading} />
        <div className="workspace-page" aria-hidden={loading}>
          <Outlet />
        </div>
      </div>
    </div>
  );
};

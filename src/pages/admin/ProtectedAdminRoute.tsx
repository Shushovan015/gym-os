import { useEffect, useState } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { phpSession } from "@src/Client/phpApi";
export default function ProtectedAdminRoute() {
  const [loading, setLoading] = useState(true);
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let alive = true;
    phpSession()
      .then(({ user }) => {
        if (alive) setAllowed(user?.role === "admin");
      })
      .catch(() => {
        if (alive) setAllowed(false);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  if (loading) return <div className="p-6 text-white">Checking admin access...</div>;
  if (!allowed) return <Navigate to="/admin/login" replace />;
  return <Outlet />;
}

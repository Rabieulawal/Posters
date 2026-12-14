import { Link, NavLink } from "react-router-dom";
import { currentPath, loginHref, useSession } from "../lib/session";

export function Nav() {
  const { session, status, isSignedIn, isAdmin, logout } = useSession();
  const displayName = session?.user?.displayName ?? "";
  const firstName = displayName.split(/\s+/)[0] || "Account";

  return (
    <header className="site-header">
      <div className="container nav">
        <Link to="/" className="brand" aria-label="Hack Club Posters home">
          <img
            className="brand-icon"
            src="/icon-rounded.svg"
            alt=""
            width={30}
            height={30}
          />
          <span className="brand-text">
            <span className="brand-org">Hack Club</span>
            <span className="brand-product">Posters</span>
          </span>
        </Link>

        <nav className="nav-links" aria-label="Main">
          <NavLink
            to="/upload"
            className={({ isActive }) => `nav-link${isActive ? " is-active" : ""}`}
          >
            Upload
          </NavLink>

          {isAdmin ? (
            <NavLink
              to="/admin"
              className={({ isActive }) => `nav-link${isActive ? " is-active" : ""}`}
            >
              Admin
            </NavLink>
          ) : null}

          {status === "loading" ? (
            <span className="nav-placeholder" aria-hidden="true" />
          ) : null}

          {status === "ready" && isSignedIn ? (
            <>
              <NavLink
                to="/my-submissions"
                className={({ isActive }) => `nav-link${isActive ? " is-active" : ""}`}
              >
                My submissions
              </NavLink>
              <span className="nav-user">
                <span className="avatar" aria-hidden="true">
                  {session?.user?.initials ?? "?"}
                </span>
                <span className="nav-user-name">{firstName}</span>
              </span>
              <button type="button" className="nav-link nav-button" onClick={() => void logout()}>
                Sign out
              </button>
            </>
          ) : null}

          {status === "ready" && !isSignedIn ? (
            <a className="button button-small" href={loginHref(currentPath())}>
              Sign in
            </a>
          ) : null}

          {status === "error" ? (
            <a className="button button-small" href={loginHref(currentPath())}>
              Sign in
            </a>
          ) : null}
        </nav>
      </div>
    </header>
  );
}

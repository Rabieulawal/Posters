import type { ReactNode } from "react";
import { currentPath, loginHref } from "../lib/session";
import { EmptyState } from "./EmptyState";

interface AuthPromptProps {
  title: string;
  children: ReactNode;
  actionLabel?: string;
}

export function AuthPrompt({ title, children, actionLabel = "Sign in with Hack Club" }: AuthPromptProps) {
  return (
    <EmptyState
      title={title}
      action={
        <a className="button" href={loginHref(currentPath())}>
          {actionLabel}
        </a>
      }
    >
      {children}
    </EmptyState>
  );
}

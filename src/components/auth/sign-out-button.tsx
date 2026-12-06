"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { postAuth } from "./auth-api";

/** Signs out by deleting this session on the server (Better Auth's /sign-out). */
export function SignOutButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      disabled={pending}
      aria-disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await postAuth("/sign-out", {});
          router.push("/sign-in?notice=signed-out");
          router.refresh();
        })
      }
    >
      {pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}

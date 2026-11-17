import { useState } from "react";
import { AlertDialog as AlertPrimitive } from "radix-ui";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import type { HostKeyPrompt } from "@/services/client";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

type Props = {
  prompt: HostKeyPrompt | null;
  busy: boolean;
  onTrust: (prompt: HostKeyPrompt) => void;
  onCancel: () => void;
};

/**
 * Asks the user to confirm an SSH server's key, like OpenSSH does on first connect.
 * When the key has changed since it was trusted, the dialog warns about interception and the
 * user must explicitly confirm the change before the new key can replace the old one.
 */
export function HostKeyDialog({ prompt, busy, onTrust, onCancel }: Props) {
  const [confirmed, setConfirmed] = useState(false);
  const changed = !!prompt?.previousFingerprint;

  return (
    <AlertPrimitive.Root
      open={!!prompt}
      onOpenChange={(open) => {
        if (!open) {
          setConfirmed(false);
          onCancel();
        }
      }}
    >
      <AlertPrimitive.Portal>
        <AlertPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <AlertPrimitive.Content className="fixed top-1/2 left-1/2 z-50 w-[480px] -translate-x-1/2 -translate-y-1/2 border border-border-strong bg-surface p-5 shadow-[0_24px_64px_-12px_rgb(0_0_0/0.5)]">
          {prompt && (
            <>
              <div className="flex items-start gap-2.5">
                {changed ? (
                  <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" />
                ) : (
                  <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary-text" />
                )}
                <div className="min-w-0">
                  <AlertPrimitive.Title className="text-[15px] font-semibold">
                    {changed ? "The SSH server's key has changed" : "Trust this SSH server?"}
                  </AlertPrimitive.Title>
                  <AlertPrimitive.Description className="mt-1.5 text-[13px] text-muted-foreground">
                    {changed
                      ? "This can mean someone is intercepting the connection. Only continue if your administrator confirms the server's key was changed."
                      : "This is the first connection to this server. Check that the fingerprint matches the one your administrator gave you."}
                  </AlertPrimitive.Description>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 border border-border bg-surface-2 px-3 py-2.5 text-xs">
                <dt className="text-subtle-foreground">Server</dt>
                <dd className="font-mono break-all">
                  {prompt.host}:{prompt.port}
                </dd>
                <dt className="text-subtle-foreground">Key type</dt>
                <dd className="font-mono">{prompt.algorithm}</dd>
                {changed && (
                  <>
                    <dt className="text-subtle-foreground">Trusted before</dt>
                    <dd className="font-mono break-all text-muted-foreground line-through">
                      {prompt.previousFingerprint}
                    </dd>
                  </>
                )}
                <dt className="text-subtle-foreground">{changed ? "New key" : "Fingerprint"}</dt>
                <dd className={cn("font-mono break-all", changed && "text-danger")}>{prompt.fingerprint}</dd>
              </dl>

              {changed && (
                <label className="mt-4 flex cursor-pointer items-start gap-2.5">
                  <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} className="mt-0.5" />
                  <span className="text-[13px]">My administrator confirmed this new key.</span>
                </label>
              )}

              <div className="mt-5 flex justify-end gap-2">
                <AlertPrimitive.Cancel className={buttonVariants({ variant: "secondary" })}>
                  Cancel
                </AlertPrimitive.Cancel>
                <button
                  type="button"
                  disabled={busy || (changed && !confirmed)}
                  onClick={() => onTrust(prompt)}
                  className={buttonVariants({ variant: changed ? "danger" : "primary" })}
                >
                  {changed ? "Replace key and connect" : "Trust and connect"}
                </button>
              </div>
            </>
          )}
        </AlertPrimitive.Content>
      </AlertPrimitive.Portal>
    </AlertPrimitive.Root>
  );
}

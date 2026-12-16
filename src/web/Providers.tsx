import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ArrowSquareOutIcon, CheckIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { api, type ProviderSummary } from "./api";

function OAuthRow({ provider, onConnected, onRemove }: { provider: ProviderSummary; onConnected: () => Promise<void>; onRemove: (id: string) => Promise<void> }) {
  const [device, setDevice] = useState<{ userCode: string; verificationUrl: string; intervalSeconds: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (device === null) return;
    let active = true;
    const timer = setInterval(() => {
      void api.pollProviderDeviceLogin(provider.id).then((result) => {
        if (!active) return;
        if (result.status === "complete") {
          setDevice(null);
          setError(null);
          void onConnected();
        } else if (result.status === "expired") {
          setDevice(null);
          setError("Code expired");
        } else if (result.status === "error") {
          setDevice(null);
          setError(result.error);
        }
      });
    }, Math.max(device.intervalSeconds, 3) * 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [device, onConnected, provider.id]);

  const start = () => {
    setBusy(true);
    setError(null);
    void api
      .startProviderDeviceLogin(provider.id)
      .then((started) => setDevice(started))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    setDevice(null);
    void onRemove(provider.id).finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-2 border-t border-fb-line py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{provider.name}</span>
          <span className="fb-caption text-fb-preview">{provider.modelCount} models · Subscription</span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {provider.configured ? (
            <>
              <span className="fb-caption flex items-center gap-1 text-fb-preview"><CheckIcon size={12} />Connected</span>
              <Button size="sm" variant="secondary" aria-label={`Disconnect ${provider.name}`} disabled={busy} onClick={remove}><TrashIcon size={12} /></Button>
            </>
          ) : (
            <Button size="sm" variant="action" disabled={busy} onClick={device === null ? start : () => setDevice(null)}>{device === null ? "Sign in" : "Cancel"}</Button>
          )}
        </div>
      </div>
      {device !== null ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-fb-line px-2.5 py-2">
          <span className="font-mono text-sm font-semibold tracking-wider">{device.userCode}</span>
          <a href={device.verificationUrl} target="_blank" rel="noreferrer" className="fb-caption flex items-center gap-1 font-medium text-fb-accent underline">
            Open sign-in <ArrowSquareOutIcon size={12} />
          </a>
        </div>
      ) : null}
      {error !== null ? <span className="fb-caption text-fb-danger">{error}</span> : null}
    </div>
  );
}

function BuiltinRow({ provider, onSave, onRemove }: { provider: ProviderSummary; onSave: (id: string, input: { apiKey: string; accountId?: string }) => Promise<void>; onRemove: (id: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [accountId, setAccountId] = useState(provider.accountId ?? "");
  const [busy, setBusy] = useState(false);

  const save = () => {
    if (apiKey.trim() === "" || (provider.needsAccountId && accountId.trim() === "")) return;
    setBusy(true);
    void onSave(provider.id, { apiKey: apiKey.trim(), ...(provider.needsAccountId ? { accountId: accountId.trim() } : {}) })
      .then(() => {
        setApiKey("");
        setEditing(false);
      })
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    void onRemove(provider.id).finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-2 border-t border-fb-line py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{provider.name}</span>
          <span className="fb-caption text-fb-preview">
            {provider.modelCount} models{provider.accountId ? ` · ${provider.accountId}` : ""}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {provider.configured ? (
            <>
              <span className="fb-caption flex items-center gap-1 text-fb-preview"><CheckIcon size={12} />Connected</span>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing((open) => !open)}>{editing ? "Cancel" : "Update"}</Button>
              <Button size="sm" variant="secondary" aria-label={`Remove ${provider.name}`} disabled={busy} onClick={remove}><TrashIcon size={12} /></Button>
            </>
          ) : (
            <Button size="sm" variant="action" disabled={busy} onClick={() => setEditing((open) => !open)}>{editing ? "Cancel" : "Connect"}</Button>
          )}
        </div>
      </div>
      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {provider.needsAccountId ? <Input aria-label="Account ID" placeholder="Cloudflare Account ID" size="sm" value={accountId} onChange={(event) => setAccountId(event.target.value)} /> : null}
          <div className="flex gap-2">
            <Input aria-label={`${provider.name} API key`} placeholder="API key" type="password" size="sm" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
            <Button type="submit" size="sm" variant="action" className="shrink-0" disabled={busy || apiKey.trim() === "" || (provider.needsAccountId && accountId.trim() === "")}>Save</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export function ProvidersModal({
  providers,
  onSaveBuiltin,
  onAddCustom,
  onOAuthConnected,
  onRemove,
  onClose,
}: {
  providers: ProviderSummary[];
  onSaveBuiltin: (id: string, input: { apiKey: string; accountId?: string }) => Promise<void>;
  onAddCustom: (input: { name: string; baseUrl: string; apiKey?: string; models: string[] }) => Promise<void>;
  onOAuthConnected: () => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [addingCustom, setAddingCustom] = useState(false);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [modelsText, setModelsText] = useState("");
  const [busy, setBusy] = useState(false);

  const builtins = providers.filter((item) => item.kind === "builtin");
  const customs = providers.filter((item) => item.kind === "custom");

  const submitCustom = () => {
    const models = modelsText.split(",").map((item) => item.trim()).filter(Boolean);
    if (name.trim() === "" || baseUrl.trim() === "" || models.length === 0) return;
    setBusy(true);
    void onAddCustom({ name: name.trim(), baseUrl: baseUrl.trim(), ...(apiKey.trim() === "" ? {} : { apiKey: apiKey.trim() }), models })
      .then(() => {
        setName("");
        setBaseUrl("");
        setApiKey("");
        setModelsText("");
        setAddingCustom(false);
      })
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[80dvh] flex-col gap-3 sm:max-w-lg">
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>Providers</DialogTitle>
          <Button size="sm" variant="secondary" onClick={() => setAddingCustom((open) => !open)}>
            <PlusIcon size={12} />Custom endpoint
          </Button>
        </div>
        {addingCustom ? (
          <form
            className="flex flex-col gap-2 rounded-lg border border-fb-line p-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              submitCustom();
            }}
          >
            <Input aria-label="Name" placeholder="Name (e.g. Ollama, vLLM, LiteLLM)" size="sm" value={name} onChange={(event) => setName(event.target.value)} />
            <Input aria-label="Base URL" placeholder="https://.../v1" size="sm" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
            <Input aria-label="API key" placeholder="API key (optional)" type="password" size="sm" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
            <Input aria-label="Models" placeholder="Model IDs (comma-separated)" size="sm" value={modelsText} onChange={(event) => setModelsText(event.target.value)} />
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => setAddingCustom(false)}>Cancel</Button>
              <Button type="submit" size="sm" variant="action" disabled={busy || name.trim() === "" || baseUrl.trim() === "" || modelsText.trim() === ""}>Add</Button>
            </div>
          </form>
        ) : null}
        <div className="flex-1 overflow-y-auto pr-1 text-[13px] leading-[18px]">
          {customs.map((provider) => (
            <div key={provider.id} className="flex items-center justify-between gap-2 border-t border-fb-line py-2">
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{provider.name}</span>
                <span className="fb-caption truncate text-fb-preview">{provider.baseUrl} · {provider.models.join(", ")}</span>
              </span>
              <Button size="sm" variant="secondary" aria-label={`Remove ${provider.name}`} onClick={() => void onRemove(provider.id)}><TrashIcon size={12} /></Button>
            </div>
          ))}
          {builtins.map((provider) =>
            provider.authType === "oauth" ? (
              <OAuthRow key={provider.id} provider={provider} onConnected={onOAuthConnected} onRemove={onRemove} />
            ) : (
              <BuiltinRow key={provider.id} provider={provider} onSave={onSaveBuiltin} onRemove={onRemove} />
            ),
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

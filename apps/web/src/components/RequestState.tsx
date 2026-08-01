import { AlertCircle, LoaderCircle } from "lucide-react";

export function LoadingState({ label }: { label: string }): React.JSX.Element {
  return (
    <div aria-live="polite" className="request-state">
      <LoaderCircle aria-hidden="true" className="spin" size={22} />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({ error }: { error: Error }): React.JSX.Element {
  return (
    <div className="request-state request-error" role="alert">
      <AlertCircle aria-hidden="true" size={22} />
      <div>
        <strong>Unable to load data</strong>
        <p>{error.message}</p>
      </div>
    </div>
  );
}

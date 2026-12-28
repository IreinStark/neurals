import { loginUrl } from "./studioLogin";
import { card, primary } from "./ui";

/** Boards share the studio's login, so this only leads there and back. */
export function LoginPrompt({ back }: { back: string }) {
  return (
    <div className={`${card} max-w-sm`}>
      <h2 className="text-lg font-medium">Log in to use boards</h2>
      <p className="text-muted">Use your Neural Style account. You&rsquo;ll come straight back here.</p>
      <a href={loginUrl(back)} className={`${primary} self-start`}>
        Log in
      </a>
    </div>
  );
}

export function LoginProblem({ message }: { message: string }) {
  return (
    <div className={card}>
      <p role="alert">{message}</p>
      <button type="button" className={`${primary} self-start`} onClick={() => window.location.reload()}>
        Try again
      </button>
    </div>
  );
}

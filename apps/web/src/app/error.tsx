'use client';
// Shown when a page fails while rendering (for example the API is unreachable). Deliberately generic: no technical detail reaches the user.
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <>
      <h1>Something went wrong</h1>
      <p role="alert">We could not load this page. Please try again in a moment.</p>
      <p><button className="primary" type="button" onClick={() => reset()}>Try again</button></p>
    </>
  );
}

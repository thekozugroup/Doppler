/** The same offset waves are used for the app icon and the project README. */
export function Wordmark() {
  return (
    <span className="wordmark inline-flex items-center gap-1.5" translate="no">
      <img
        src="/icon.svg"
        width="32"
        height="32"
        alt=""
        className="-ml-1 shrink-0 mix-blend-multiply invert dark:mix-blend-screen dark:invert-0"
      />
      Doppler
    </span>
  )
}

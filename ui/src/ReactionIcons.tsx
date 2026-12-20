export function ReactionIcon({kind}: {kind: 'like' | 'coin' | 'star'}) {
  return <svg className="reaction-icon" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
    {kind === 'like' ? <path d="M3 13.5Q3 12 4.5 12h3Q9 12 9 13.5v13Q9 28 7.5 28h-3Q3 28 3 26.5ZM11 13c2.2-2.5 4.1-5.8 5.2-9.5.3-1 1.2-1.6 2.2-1.3 3.6 1 3.4 4.2 2.4 8.2l-.4 1.5h6.3c2.1 0 3.5 1.8 3 4l-2.3 9.3c-.5 1.9-2 2.8-4.2 2.8H15l-4-1Z"/> :
      kind === 'coin' ? <>
        <circle cx="16" cy="16" r="13.3" stroke="currentColor" strokeWidth="2.4" fill="none"/>
        <path fillRule="evenodd" d="M16 5a11 11 0 1 0 0 22 11 11 0 0 0 0-22Zm-6 5 12-1v2.2l-4.9.4v2h5.4v6.2c0 1.6-.9 2.4-2.5 2.4h-1.7v-2.1h1.5q.5 0 .5-.6v-3.8h-3.2V24h-2.2v-8.3h-3.2v6.5H9.5v-8.6h5.4v-1.8l-4.9.4Z"/>
      </> : <path d="M14.4 3.2q1.6-3 3.2 0l3.6 7.1 7.6 1.1q3.5.5 1 3l-5.6 5.5 1.3 7.7q.6 3.4-2.4 1.8L16 25.7l-7.1 3.7q-3 1.6-2.4-1.8l1.3-7.7-5.6-5.5q-2.5-2.5 1-3l7.6-1.1Z"/>}
  </svg>
}

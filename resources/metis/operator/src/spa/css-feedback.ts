/** Owner feedback inbox. The list is metadata; the drawer is fetched when a row opens. */
export const FEEDBACK_CSS = `
[data-page-feedback] header { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
[data-page-feedback] label { display: inline-flex; gap: 6px; align-items: center; }
[data-page-feedback] .fb-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
[data-page-feedback] .fb-row {
  display: flex; gap: 12px; width: 100%; text-align: left; align-items: center;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-card);
  padding: 10px 12px; cursor: pointer; color: var(--ink);
}
[data-page-feedback] [data-feedback-error]:empty { display: none; }
[data-page-feedback] [data-feedback-error] { margin: 12px 0 0; }
[data-page-feedback] .fb-drawer {
  margin-top: 16px; padding: 16px; background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--radius-card);
}
[data-page-feedback] .fb-actions { display: flex; gap: 8px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
[data-page-feedback] input[data-feedback-title] { width: 22rem; max-width: 100%; }
[data-page-feedback] input[data-feedback-note] { width: 16rem; max-width: 100%; }
[data-page-feedback] img[data-feedback-shot] { max-width: 100%; height: auto; }
[data-page-feedback] pre { white-space: pre-wrap; word-break: break-word; }
`

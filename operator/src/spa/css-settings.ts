/**
 * Settings page layout and grouped configuration form styles (E12).
 * Zero raw hex literals: uses design-system tokens only.
 */
export const SETTINGS_CSS = `
.set-shell { display: grid; gap: 14px; }
.set-card { padding: 16px; }
.set-form { display: grid; gap: 12px; margin-top: 8px; }
.set-grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.set-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.set-form label {
  display: grid; gap: 5px; font-size: 12px; font-weight: 500; color: var(--ink-2);
}
.set-form input, .set-form select {
  padding: 8px 10px; border-radius: var(--radius-control);
  border: 1px solid var(--border-2); background: var(--surface-2);
  color: var(--ink); font: 500 12.5px var(--font-body);
}
.set-form input:focus, .set-form select:focus {
  outline: none; border-color: var(--accent); box-shadow: var(--shadow-ring);
}
.set-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.set-status { font-size: 12px; }
@media (max-width: 760px) {
  .set-grid, .set-grid-3 { grid-template-columns: 1fr; }
}
`

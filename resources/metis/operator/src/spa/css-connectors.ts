/**
 * Connectors page layout, catalog cards, status pills, and Add Connector modal (E12).
 * Zero raw hex literals: uses design-system tokens only.
 */
export const CONNECTORS_CSS = `
.conn-shell { display: grid; gap: 14px; }
.conn-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; margin-bottom: 10px;
}
.conn-health {
  display: inline-flex; align-items: center; padding: 2px 8px;
  border-radius: var(--radius-pill); font: 700 10.5px var(--font-mono);
}
.conn-health.is-connected { background: color-mix(in srgb, var(--ok) 16%, transparent); color: var(--ok); }
.conn-health.is-failing { background: color-mix(in srgb, var(--danger) 16%, transparent); color: var(--danger); }
.conn-health.is-untested { background: var(--surface-2); color: var(--ink-2); }
.conn-health.is-revoked { background: color-mix(in srgb, var(--warn) 16%, transparent); color: var(--warn); }
.conn-row-actions { display: inline-flex; gap: 6px; flex-wrap: wrap; }
.conn-catalog-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px; margin-top: 8px;
}
.conn-cat-item {
  display: flex; flex-direction: column; gap: 6px; padding: 12px;
  border-radius: var(--radius-control); background: var(--surface-2);
  border: 1px solid var(--border); text-align: left;
}
.conn-cat-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.conn-cat-top strong { font-size: 13px; color: var(--ink); }
.conn-cat-desc { font-size: 11.5px; color: var(--ink-2); margin: 0; flex: 1; }
.conn-cat-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; }

.conn-modal-backdrop {
  position: fixed; inset: 0; z-index: 85;
  background: color-mix(in srgb, var(--ink) 45%, transparent);
  display: grid; place-items: center; padding: 16px;
}
.conn-modal-backdrop[hidden] { display: none !important; }
.conn-modal {
  width: min(560px, 100%); max-height: 90vh; overflow-y: auto;
  padding: 18px 20px; box-shadow: var(--shadow);
}
.conn-modal-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; margin-bottom: 12px;
}
.conn-modal-head h3 { margin: 0; font-size: 16px; }
.conn-form { display: grid; gap: 10px; }
.conn-form label { display: grid; gap: 4px; font-size: 12px; font-weight: 500; color: var(--ink-2); }
.conn-form input[type="text"], .conn-form input[type="password"], .conn-form input[type="url"], .conn-form select {
  padding: 8px 10px; border-radius: var(--radius-control);
  border: 1px solid var(--border-2); background: var(--surface-2);
  color: var(--ink); font: 500 12.5px var(--font-body);
}
.conn-dynamic-fields { display: grid; gap: 10px; }
.conn-form-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-items: end; }
.conn-check-lbl { display: flex !important; align-items: center; gap: 8px; padding-bottom: 8px; }
.conn-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.conn-probe-msg { margin: 0; font-size: 12px; min-height: 16px; }

@media (max-width: 900px) {
  .conn-catalog-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .conn-catalog-grid, .conn-form-row { grid-template-columns: 1fr; }
}
`

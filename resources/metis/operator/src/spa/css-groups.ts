/**
 * Groups page CSS: token-only layout and Mantu governance card styles (zero raw hex literals).
 */
export const GROUPS_CSS = `
.gov-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--s-3);
  margin-bottom: var(--s-4);
}
.gov-kpi {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: var(--s-4);
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
}
.gov-kpi-val {
  font-size: 1.5rem;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--fg);
}
.gov-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: var(--s-4);
  margin-bottom: var(--s-4);
}
.gov-card {
  display: flex;
  flex-direction: column;
  gap: var(--s-3);
}
.gov-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--s-3);
}
.gov-title-row {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
}
.gov-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--fg);
}
.gov-notes {
  margin: var(--s-1) 0 0;
}
.gov-tier-select {
  min-width: 120px;
}
.gov-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--s-2);
  padding: var(--s-2) var(--s-3);
  border-radius: var(--r-sm);
  background: var(--bg);
  border: 1px solid var(--border);
}
.gov-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.gov-stat span {
  font-size: 0.72rem;
  color: var(--muted);
}
.gov-stat strong {
  font-size: 0.95rem;
  color: var(--fg);
}
.gov-members {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
}
.gov-empty-members {
  margin: 0;
}
.gov-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg);
  font-size: 0.78rem;
}
.gov-chip-kind {
  font-size: 0.68rem;
  text-transform: uppercase;
  color: var(--muted);
}
.gov-chip-val {
  color: var(--fg);
  font-family: var(--mono);
  font-size: 0.75rem;
}
.gov-chip-rm {
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 0.9rem;
  line-height: 1;
}
.gov-chip-rm:hover {
  color: var(--fg);
}
.gov-add-form {
  display: flex;
  gap: var(--s-2);
  align-items: center;
}
.gov-add-form input {
  flex: 1 1 auto;
  min-width: 0;
}
.gov-once {
  margin-top: var(--s-1);
}
.gov-foot {
  margin-top: auto;
  padding-top: var(--s-2);
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.78rem;
}
.gov-del-link {
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  text-decoration: underline;
  font-size: 0.78rem;
}
.gov-del-link:hover {
  color: var(--fg);
}
.gov-create-form {
  display: flex;
  flex-direction: column;
  gap: var(--s-3);
}
.gov-grow {
  flex: 1 1 auto;
}
.gov-assign-row {
  display: flex;
  gap: var(--s-2);
  align-items: center;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
@media (max-width: 960px) {
  .gov-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 600px) {
  .gov-kpis {
    grid-template-columns: 1fr;
  }
  .gov-grid {
    grid-template-columns: 1fr;
  }
}
`

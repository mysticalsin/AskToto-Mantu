/**
 * The registration the renderer is allowed to see.
 * No path, hash, argument, environment name, secret or scope leaves this function.
 */
import type { CustomMcpView } from '@shared/custom-mcp'
import type { Registration } from './registry'
import { toolViews } from './service-helpers'
import { targetLabel } from './stdio-launch'

export function toView(
  reg: Registration,
  hasSecret: (id: string) => boolean,
  listed: (tool: string) => boolean = () => true
): CustomMcpView {
  return {
    id: reg.id,
    label: reg.label,
    ...(reg.catalogId ? { catalogId: reg.catalogId } : {}),
    transport: reg.transport.kind,
    target: targetLabel(reg.transport),
    authType: reg.auth.type,
    hasSecret: reg.auth.type === 'none' || reg.auth.type === 'entra' ? false : hasSecret(reg.id),
    state: reg.state,
    health: reg.health,
    tools: toolViews(reg, listed),
    ...(reg.lastError ? { lastError: reg.lastError } : {}),
    ...(reg.rule ? { rule: reg.rule } : {})
  }
}

/**
 * MCP tool annotations (WP5 / S6 of the MCP/API hardening plan).
 *
 * Hosts (Claude, Cursor, …) use these hints to decide what an agent may run
 * without asking: read-only tools can be auto-approved, destructive ones
 * deserve a confirmation. None of the 55 tools carried any, so a host had to
 * treat `crismo_list_diagrams` and `crismo_delete_diagram` (cascading) alike.
 *
 * EVERY tool must be listed here: registering an unlisted tool throws at
 * startup, and `tool-annotations.test.ts` checks the full set.
 *
 * - read:        changes nothing
 * - write:       adds or changes data, nothing is lost
 * - destructive: deletes data or REPLACES it (patch replaces the whole
 *                diagram, restore replaces it with a milestone)
 * - idempotent:  calling twice with the same input has the same effect as once
 */
/** Tools registered only with createServer({ workspaceArg: true }) (staff multi-workspace). */
export const WORKSPACE_ONLY_TOOLS: ReadonlySet<string> = new Set(['crismo_list_workspaces']);

export type ToolKind = 'read' | 'write' | 'destructive';

export interface ToolAnnotationSpec {
  kind: ToolKind;
  idempotent: boolean;
}

const R: ToolAnnotationSpec = { kind: 'read', idempotent: true };
const W: ToolAnnotationSpec = { kind: 'write', idempotent: false };
const WI: ToolAnnotationSpec = { kind: 'write', idempotent: true };
const D: ToolAnnotationSpec = { kind: 'destructive', idempotent: true };
const DN: ToolAnnotationSpec = { kind: 'destructive', idempotent: false };

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotationSpec> = {
  crismo_auth_status: R,
  // Staff multi-workspace only (registered with createServer({ workspaceArg: true })).
  crismo_list_workspaces: R,

  crismo_list_diagrams: R,
  crismo_get_diagram: R,
  crismo_get_diagram_with_attributes: R,
  crismo_patch_diagram: D, // replaces the whole diagram XML
  crismo_create_diagram: W,
  crismo_delete_diagram: D, // cascades: links, values, shares, milestones

  crismo_list_links: R,
  crismo_link_diagram: WI,
  crismo_unlink_diagram: D,

  crismo_vc_list: R,
  crismo_vc_get: R,
  crismo_vc_templates: R,
  crismo_vc_segments: R,
  crismo_vc_context: R,
  crismo_vc_create: W,
  crismo_vc_update: WI,
  crismo_vc_duplicate: W,
  crismo_vc_add_segment: W,
  crismo_vc_link_diagram: WI,
  crismo_vc_delete: D,
  crismo_vc_delete_segment: D,
  crismo_vc_unlink_diagram: D,

  crismo_dict_list: R,
  crismo_dict_get: R,
  crismo_dict_entries: R,
  crismo_dict_search: R,
  crismo_dict_entry_usages: R,
  crismo_dict_create: W,
  crismo_dict_add_entry: W,
  crismo_dict_update_entry: WI,
  crismo_dict_link_element: WI,
  crismo_dict_delete: D,
  crismo_dict_delete_entry: D,
  crismo_dict_unlink_element: D,

  crismo_attr_list: R,
  crismo_attr_get_element: R,
  crismo_attr_get_entry: R,
  crismo_attr_create: W,
  crismo_attr_set_element: WI,
  crismo_attr_set_entry: WI,
  crismo_attr_delete: D,
  crismo_attr_unset_element: D,
  crismo_attr_unset_entry: D,

  crismo_share_list: R,
  crismo_share_get: R,
  crismo_share_create: W,
  crismo_share_deactivate: D,
  crismo_share_delete: D,

  crismo_milestone_list: R,
  crismo_milestone_get: R,
  crismo_milestone_compare: R,
  crismo_milestone_create: W,
  crismo_milestone_restore: DN, // replaces the diagram; writes a backup each time
  crismo_milestone_delete: D,
};

/** MCP `ToolAnnotations` for a registered tool. Throws for an unlisted tool. */
export function annotationsFor(tool: string): {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
} {
  const spec = TOOL_ANNOTATIONS[tool];
  if (!spec) {
    throw new Error(`MCP tool "${tool}" has no annotation: add it to packages/mcp/src/tool-annotations.ts`);
  }
  return {
    readOnlyHint: spec.kind === 'read',
    destructiveHint: spec.kind === 'destructive',
    idempotentHint: spec.idempotent,
    // Only touches the caller's own Crismo workspace.
    openWorldHint: false,
  };
}

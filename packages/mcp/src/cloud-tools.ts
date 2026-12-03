import { z } from 'zod/v3';

// ── Cloud Tool Input Schemas ───────────────────────────────

export const AuthStatusInput = {};

export const ListDiagramsInput = {};

export const GetDiagramInput = {
  diagramId: z.string().describe('Crismo Cloud diagram ID'),
};

// Writes are XML-only. The API removed the structured JSON-patch engines
// (they corrupted diagrams) and rejects any body without `xml` with a 400, so
// the old `patch` object schema is gone rather than kept as a trap.
const BpmnXml = z
  .string()
  .min(1, 'xml must be the complete BPMN 2.0 document, not empty')
  .describe(
    'The COMPLETE BPMN 2.0 XML document (<bpmn:definitions> including the BPMNDiagram/DI section). ' +
    'Not a fragment and not a diff: it replaces the stored diagram as-is.',
  );

export const PatchDiagramInput = {
  diagramId: z.string().describe('Diagram ID to modify'),
  xml: BpmnXml,
  author: z.string().optional().describe('Who is making this change (shown as "updated by")'),
  message: z.string().optional().describe('Description of the change (recorded in the diagram changelog)'),
};

export const CreateDiagramInput = {
  name: z.string().describe('Name for the new diagram'),
  xml: BpmnXml.optional().describe(
    'Complete BPMN 2.0 XML to store 1:1 (ids, pools, lanes and DI preserved). Omit for a blank diagram.',
  ),
  author: z.string().optional().describe('Who is creating this'),
};

// ── Cloud Tool Descriptions ────────────────────────────────

export const CLOUD_TOOL_DESCRIPTIONS = {
  crismo_auth_status: 'Check Crismo Cloud authentication status: who you are, your role in the workspace, what you can see (visibility: all, or published-only for view-only roles) and whether you can write (canWrite).',
  crismo_list_diagrams: 'List the BPMN diagrams your role can see in the workspace. View-only roles (Contributor) see PUBLISHED diagrams only, so an empty or shorter list does not mean diagrams were deleted; check crismo_auth_status.',
  crismo_get_diagram: 'Get a BPMN diagram as its complete BPMN 2.0 XML (elements, lanes, flows and DI with positions). For view-only roles, unpublished diagrams answer "not found". To change a diagram: read this XML, edit it, and send the whole document back with crismo_patch_diagram.',
  crismo_patch_diagram: 'Replace a diagram with an edited version of its complete BPMN 2.0 XML. Call crismo_get_diagram immediately before, edit that XML (keep existing ids so attributes, dictionary links and comments stay attached), then send the whole document. The server parses and saves it; semantic problems (e.g. missing end event) come back in `issues` but do not block the save. Malformed XML is rejected and nothing is written.',
  crismo_create_diagram: 'Create a new diagram from complete BPMN 2.0 XML, stored 1:1 (use it to copy a diagram between workspaces: crismo_get_diagram in one, crismo_create_diagram in the other). Omit xml for a blank diagram.',
} as const;

// ── Staff multi-workspace (02-Design-Docs/staff-multi-workspace-claude.md) ──

export const WORKSPACE_ARG_DESCRIPTION =
  'Workspace this call acts in: the name or id from crismo_list_workspaces. ' +
  'Keep using the workspace the user is working in during this conversation; ' +
  'only change it when the user asks to work somewhere else.';

export const LIST_WORKSPACES_DESCRIPTION =
  'List the Crismo workspaces you can work in (your own workspace first, then the ones granted to you), ' +
  'with your role in each. Every other Crismo tool takes a `workspace` argument: pass the name or id from this list. ' +
  'Call this first when the user mentions a workspace or prospect, or when a call says the workspace is unknown or revoked.';

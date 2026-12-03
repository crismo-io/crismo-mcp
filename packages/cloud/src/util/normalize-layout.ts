/**
 * normalize-layout.ts — enforce standard BPMN shape sizes on diagram DI.
 *
 * Convention: activities (task / subProcess / callActivity / …) always render
 * at the standard 100×80. When a diagram is created or updated from raw XML via
 * the CLI, hand- or tool-authored shapes may carry non-standard sizes; this
 * normalizes them so activity size cannot drift. Events (36×36) and gateways
 * (50×50) are left to their standard authoring — only activity width/height is
 * enforced.
 *
 * Pure string transform (no bpmn-moddle dependency), safe to run on every
 * engine=xml create/patch.
 */

const ACTIVITY_TAGS = [
  'task', 'userTask', 'serviceTask', 'manualTask', 'scriptTask',
  'businessRuleTask', 'sendTask', 'receiveTask',
  'subProcess', 'callActivity', 'adHocSubProcess', 'transaction',
];

const STD_WIDTH = 100;
const STD_HEIGHT = 80;

/** Force every activity BPMNShape to the standard 100×80. Returns new XML. */
export function normalizeXmlLayout(xml: string): string {
  if (typeof xml !== 'string' || !xml.includes('BPMNShape')) return xml;

  // 1) collect element IDs that are activities (any namespace prefix)
  const activityIds = new Set<string>();
  const idRe = new RegExp(
    `<(?:\\w+:)?(?:${ACTIVITY_TAGS.join('|')})\\b[^>]*\\bid="([^"]+)"`,
    'g',
  );
  for (const m of xml.matchAll(idRe)) activityIds.add(m[1]);
  if (activityIds.size === 0) return xml;

  // 2) for each BPMNShape of an activity, force its Bounds to the standard size
  const shapeRe =
    /(<(?:\w+:)?BPMNShape\b[^>]*\bbpmnElement="([^"]+)"[^>]*>)([\s\S]*?)(<\/(?:\w+:)?BPMNShape>)/g;
  return xml.replace(shapeRe, (whole, open, elId, inner, close) => {
    if (!activityIds.has(elId)) return whole;
    const newInner = inner.replace(
      /(<(?:\w+:)?Bounds\b[^>]*?)width="[\d.]+"([^>]*?)height="[\d.]+"/,
      `$1width="${STD_WIDTH}"$2height="${STD_HEIGHT}"`,
    );
    return `${open}${newInner}${close}`;
  });
}

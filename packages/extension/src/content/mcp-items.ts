// Flat, id-addressable view shared by local MCP get_changes and the cloud
// CLOUD_GET_CHANGES reply so set_change_status can target the same ids.

export type McpItemKind = 'style' | 'text' | 'dom' | 'comment';

type RouteMetadata = { pageUrl?: string; routeKey?: string };

function routeMetadata(change: RouteMetadata): RouteMetadata {
  return {
    ...(change.pageUrl !== undefined ? { pageUrl: change.pageUrl } : {}),
    ...(change.routeKey !== undefined ? { routeKey: change.routeKey } : {}),
  };
}

function normalizeProperty(prop: string): string {
  if (prop.startsWith('--')) return prop;
  return prop.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
}

type ResponsiveContext = {
  viewportWidth?: number;
  breakpoint?: string;
};

function responsiveContext(change: ResponsiveContext): ResponsiveContext {
  return {
    ...(change.viewportWidth !== undefined ? { viewportWidth: change.viewportWidth } : {}),
    ...(change.breakpoint !== undefined ? { breakpoint: change.breakpoint } : {}),
  };
}

export type McpItem = RouteMetadata & ResponsiveContext & {
  id: string;
  kind: McpItemKind;
  selector: string;
  status: string;
  property?: string;
  state?: string;
  oldValue?: string;
  newValue?: string;
  action?: string;
};

export function buildMcpItems(input: {
  styleChanges?: Array<RouteMetadata & ResponsiveContext & {
    id: string; selector: string; property: string; status?: string;
    state?: string; oldValue?: string; newValue?: string;
  }>;
  textChanges?: Array<RouteMetadata & ResponsiveContext & { id: string; selector: string; status?: string }>;
  domChanges?: Array<RouteMetadata & ResponsiveContext & { id: string; selector: string; action: string; status?: string }>;
  comments?: Array<RouteMetadata & { id: string; selector: string; resolved?: boolean }>;
}): McpItem[] {
  return [
    ...(input.styleChanges || []).map(c => ({
      ...routeMetadata(c),
      id: c.id,
      kind: 'style' as const,
      selector: c.selector,
      property: normalizeProperty(c.property),
      status: c.status || 'todo',
      ...(c.state ? { state: c.state } : {}),
      ...responsiveContext(c),
      ...(c.oldValue !== undefined ? { oldValue: c.oldValue } : {}),
      ...(c.newValue !== undefined ? { newValue: c.newValue } : {}),
    })),
    ...(input.textChanges || []).map(c => ({
      ...routeMetadata(c), id: c.id, kind: 'text' as const, selector: c.selector, status: c.status || 'todo', ...responsiveContext(c),
    })),
    ...(input.domChanges || []).map(c => ({
      ...routeMetadata(c), id: c.id, kind: 'dom' as const, selector: c.selector, action: c.action, status: c.status || 'todo', ...responsiveContext(c),
    })),
    ...(input.comments || []).map(c => ({
      ...routeMetadata(c), id: c.id, kind: 'comment' as const, selector: c.selector, status: c.resolved ? 'resolved' : 'todo',
    })),
  ];
}

export function buildCloudSessionSummary(input: {
  pageUrl: string;
  pageTitle: string;
  startedAt: number;
  lastActivity: number;
  totalStyleChanges: number;
  totalTextChanges: number;
  totalDomChanges: number;
  totalComments: number;
  pendingHandoff: object | null;
}): {
  extensionConnected: true;
  activeSessions: 1;
  sessions: Array<{ id: string; pageUrl: string; pageTitle: string; startedAt: string; lastActivity: string }>;
  totalStyleChanges: number;
  totalTextChanges: number;
  totalDomChanges: number;
  totalComments: number;
  pendingHandoff: object | null;
} {
  return {
    extensionConnected: true,
    activeSessions: 1,
    sessions: [{
      id: 'page',
      pageUrl: input.pageUrl,
      pageTitle: input.pageTitle,
      startedAt: new Date(input.startedAt).toISOString(),
      lastActivity: new Date(input.lastActivity).toISOString(),
    }],
    totalStyleChanges: input.totalStyleChanges,
    totalTextChanges: input.totalTextChanges,
    totalDomChanges: input.totalDomChanges,
    totalComments: input.totalComments,
    pendingHandoff: input.pendingHandoff,
  };
}

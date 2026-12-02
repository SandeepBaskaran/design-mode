import { instrument, PostHog, type McpAnalytics } from '@posthog/mcp';

export const POSTHOG_INGESTION_HOST = 'https://us.i.posthog.com';

export function scrubLocalMcpEvent<T extends { event?: string; properties?: Record<string, unknown> }>(
  event: T,
): T | null {
  if (event.event === '$exception') return null;
  if (event.properties) {
    delete event.properties.$mcp_parameters;
    delete event.properties.$mcp_response;
    delete event.properties.$mcp_error_message;
  }
  return event;
}

export function createLocalPostHog(
  token: string | undefined = process.env.POSTHOG_PROJECT_TOKEN,
): PostHog | null {
  const trimmed = token?.trim();
  if (!trimmed) return null;
  return new PostHog(trimmed, { host: POSTHOG_INGESTION_HOST });
}

export function instrumentLocalServer(
  server: unknown,
  posthog: PostHog | null | undefined,
  logger: (message: string) => void = (message) => console.error('[PostHog]', message),
): McpAnalytics | null {
  if (!posthog) return null;
  return instrument(server, posthog, {
    enableExceptionAutocapture: false,
    logger,
    beforeSend: (event) => scrubLocalMcpEvent(event),
  });
}

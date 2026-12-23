import { defineAppConfig } from '#imports';
import { analyticsConfig } from '@/utils/extension-analytics';

/**
 * Where usage data goes. Only production builds use the real server. Any other build sends nothing,
 * unless WXT_ANALYTICS_URL points it at a local copy of the Worker.
 */
export const ANALYTICS_URL: string | null =
	import.meta.env.MODE === 'production'
		? 'https://extension-analytics.navarchus.dev'
		: (import.meta.env.WXT_ANALYTICS_URL ?? null);

export default defineAppConfig({
	analytics: analyticsConfig({ app: 'udemy-transcript', url: ANALYTICS_URL }),
});

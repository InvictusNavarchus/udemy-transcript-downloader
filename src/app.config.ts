import { defineAppConfig } from '#imports';
import { analyticsConfig } from '@/utils/extension-analytics';

/**
 * Where usage data goes. Development builds send nothing, unless WXT_ANALYTICS_URL points them at
 * a local copy of the Worker.
 */
export const ANALYTICS_URL: string | null = import.meta.env.DEV
	? (import.meta.env.WXT_ANALYTICS_URL ?? null)
	: 'https://extension-analytics.navarchus.dev';

export default defineAppConfig({
	analytics: analyticsConfig({ app: 'udemy-transcript', url: ANALYTICS_URL }),
});

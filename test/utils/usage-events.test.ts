import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '#analytics';
import { trackEvent } from '@/utils/usage-events';

vi.mock('#analytics', () => ({ analytics: { track: vi.fn(async () => {}) } }));

beforeEach(() => {
	vi.mocked(analytics.track).mockReset().mockResolvedValue();
});

describe('trackEvent', () => {
	it('passes the event on', () => {
		trackEvent('feature_used', { feature: 'pause' }, false);
		expect(analytics.track).toHaveBeenCalledExactlyOnceWith('feature_used', { feature: 'pause' });
	});

	it('reports nothing from a private window', () => {
		trackEvent('feature_used', { feature: 'pause' }, true);
		expect(analytics.track).not.toHaveBeenCalled();
	});

	it('survives a missing background script, e.g. after an update', () => {
		vi.mocked(analytics.track).mockImplementation(() => {
			throw new Error('Extension context invalidated.');
		});
		expect(() => trackEvent('feature_used', { feature: 'pause' }, false)).not.toThrow();
	});

	it('survives a failure while sending', async () => {
		vi.mocked(analytics.track).mockRejectedValue(new Error('offline'));
		trackEvent('feature_used', { feature: 'pause' }, false);
		// Vitest fails the run on an unhandled rejection.
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
});

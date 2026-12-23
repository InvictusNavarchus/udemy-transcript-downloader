import { browser } from 'wxt/browser';
import {
	allowUsageData,
	dataPermissions,
	isUsageDataOn,
	turnOffUsageData,
	usageDataAllowed,
} from '@/utils/extension-analytics';
import { trackEvent } from '@/utils/usage-events';

function getElement<T extends HTMLElement>(id: string): T {
	const el = document.getElementById(id);
	if (!el) throw new Error(`Required element #${id} not found`);
	return el as T;
}

const question = getElement<HTMLElement>('usage-data');
const allow = getElement<HTMLButtonElement>('usage-data-allow');
const decline = getElement<HTMLButtonElement>('usage-data-decline');
const result = getElement<HTMLElement>('usage-data-result');

/** Shows the question to users who haven't answered, or who came from the popup to turn it on. */
async function showQuestion() {
	const [answer, isOn, { supported }] = await Promise.all([
		usageDataAllowed.getValue(),
		isUsageDataOn(),
		dataPermissions(),
	]);
	// Not just the answer: it stays "yes" when the user takes back Firefox's permission in about:addons.
	const cameToTurnOn = location.hash === '#usage-data' && !isOn;
	question.hidden = !supported || (answer !== null && !cameToTurnOn);
	if (!question.hidden && location.hash === '#usage-data') question.scrollIntoView({ block: 'center' });
}

function showResult(text: string) {
	question.hidden = true;
	result.hidden = false;
	result.textContent = text;
}

allow.addEventListener('click', async () => {
	// First, with nothing awaited before it: Firefox only shows its prompt in direct response to a click.
	const answer = allowUsageData();
	allow.disabled = decline.disabled = true;
	try {
		if (await answer) {
			showResult('Thank you! You can turn usage data off or delete it anytime in the popup.');
			const tab = await browser.tabs.getCurrent();
			trackEvent('consent_given', {}, tab?.incognito ?? true);
		} else {
			showResult('Firefox was not given permission, so nothing will be sent. You can change this in the popup.');
		}
	} finally {
		allow.disabled = decline.disabled = false;
	}
});

decline.addEventListener('click', async () => {
	await turnOffUsageData();
	showResult('Okay, nothing will be sent. You can change this anytime in the popup.');
});

void showQuestion();

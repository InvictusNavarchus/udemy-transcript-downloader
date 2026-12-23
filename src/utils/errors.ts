/** Why a download or a lecture failed. Fixed values, because error messages can contain anything. */
export type ErrorKind =
	| 'network'
	| 'http_401_403'
	| 'http_404'
	| 'http_429'
	| 'http_5xx'
	| 'http_other'
	| 'course_id_missing'
	| 'curriculum_shape'
	| 'captions_shape'
	| 'storage'
	| 'zip'
	| 'other';

/** An error whose cause is known. The message is for the user, the kind for the code. */
export class DownloadError extends Error {
	constructor(
		message: string,
		readonly kind: ErrorKind,
	) {
		super(message);
		this.name = 'DownloadError';
	}
}

/** Gives an error from the browser a kind and keeps its message. */
export const withKind = (error: unknown, kind: ErrorKind): DownloadError =>
	new DownloadError(error instanceof Error ? error.message : String(error), kind);

export const errorKind = (error: unknown): ErrorKind => (error instanceof DownloadError ? error.kind : 'other');

export const httpErrorKind = (status: number): ErrorKind => {
	if (status === 401 || status === 403) return 'http_401_403';
	if (status === 404) return 'http_404';
	if (status === 429) return 'http_429';
	return status >= 500 ? 'http_5xx' : 'http_other';
};

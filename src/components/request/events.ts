export const REQUEST_NAME_FOCUS_EVENT = 'yame:focus-request-name';

/** Ask the request panel to focus and select the editable request name. */
export function requestNameFocus(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REQUEST_NAME_FOCUS_EVENT));
  }
}
export const REQUEST_AUTH_FOCUS_EVENT = 'yame:focus-request-auth';

/** Ask the request panel to open its Auth tab and reveal the OAuth status. */
export function requestAuthFocus(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REQUEST_AUTH_FOCUS_EVENT));
  }
}

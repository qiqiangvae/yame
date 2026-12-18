export const REQUEST_NAME_FOCUS_EVENT = 'yame:focus-request-name';

/** Ask the request panel to focus and select the editable request name. */
export function requestNameFocus(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REQUEST_NAME_FOCUS_EVENT));
  }
}
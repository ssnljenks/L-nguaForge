import React from 'react';

/**
 * Google's Search Suggestions for grounded results (groundingMetadata.searchEntryPoint.renderedContent).
 * Google's terms require showing it, unmodified, with the grounded results it belongs to. It is third-party HTML,
 * so it runs in a sandboxed iframe: no scripts, an opaque origin, and links open in a new tab.
 */
export function buildSearchSuggestionsDocument(renderedContent: string): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><base target="_blank">' +
    '<style>html,body{margin:0;padding:0;background:transparent;overflow-x:auto;overflow-y:hidden}</style>' +
    `</head><body>${renderedContent}</body></html>`
  );
}

export const SearchSuggestions: React.FC<{html: string}> = ({html}) => {
  if (!html.trim()) return null;
  return (
    <iframe
      data-testid="google-search-suggestions"
      title="Google Search suggestions for these headlines"
      srcDoc={buildSearchSuggestionsDocument(html)}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      loading="lazy"
      className="block w-full h-[64px] rounded-lg border-0 bg-transparent"
    />
  );
};

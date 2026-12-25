// What the text fields of a doc edited together share (docSession's `fields`);
// null while the doc is edited alone, by one whole block at a time.
import { createContext, useContext } from 'react';

/** @typedef {ReturnType<typeof import('./docSession').createDocSession>['fields']} TogetherFields */
export const TogetherContext = createContext(/** @type {TogetherFields | null} */ (null));
export const useTogether = () => useContext(TogetherContext);

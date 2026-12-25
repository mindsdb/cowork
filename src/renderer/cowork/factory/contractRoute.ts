/* The contract's paths start at the sidecar's root, and BASE (../api)
   already ends in this prefix. */
const API_PREFIX = '/api/v1';

/* A path as factory-contract.ts names it, from the sidecar's root. Rest
   narrows what follows the prefix, such as a route's {placeholder}. */
export type ContractPath<Rest extends string = string> = `${typeof API_PREFIX}/${Rest}`;

/** A contract path as a route under BASE, for BASE + route or readFactoryRoute. */
export function underBase(contractPath: ContractPath): string {
  return contractPath.slice(API_PREFIX.length);
}

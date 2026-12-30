/** A person an audience names by user id: named once MindsHub answers, else `pending` or `failed`. */
export interface KnownPerson {
  id: string;
  name: string | null;
  email: string | null;
  pending?: true;
  failed?: true;
}

export function useKnownPeople(ids: readonly string[]): {
  people: KnownPerson[];
  remember: (people: readonly KnownPerson[]) => void;
  retry: () => void;
  failure: string | null;
};

export const initialOptions = {
  charset: 'utf8mb4',
  collation: '',
  owner: '',
  encoding: 'UTF8',
  template: 'template0',
};
export type Options = typeof initialOptions;

export function creationValues(options: Options, mysql: boolean) {
  const { charset, collation, encoding, template, owner } = options;
  return mysql
    ? { charset, settings: { collation } }
    : { settings: { encoding, template, owner: owner.trim() } };
}

import { manualExtension } from './fields';
import type { AppPackage, InstalledAppInstance, ExtensionInventory } from './types';

// Seed a new install only with options still offered by the destination recipe.
// The original instance keeps its configuration and website bindings.
export function parallelInstall(
  app: AppPackage,
  version: string,
  source: InstalledAppInstance,
  extensions: ExtensionInventory,
) {
  const included = new Set<string>();
  const prepared: AppPackage = {
    ...app,
    version,
    versions: [version],
    actions: app.actions.map((action) =>
      action.id !== 'install'
        ? action
        : {
            ...action,
            fields: action.fields?.map((field) => {
              if (
                field.key === 'build' &&
                source.build_method &&
                field.options?.includes(source.build_method)
              )
                return { ...field, default: source.build_method };
              if (
                field.key === 'profile' &&
                field.type === 'multiple' &&
                source.build_profile &&
                source.build_method === 'source'
              ) {
                const requested = source.build_profile.split(',');
                return {
                  ...field,
                  default: requested.filter((item) => field.options?.includes(item)).join(','),
                };
              }
              if (field.suggest === 'workbench/extensions') {
                const defaults = extensions
                  .filter(
                    (item) =>
                      item.installed &&
                      item.manageable &&
                      !item.core &&
                      item.package &&
                      !manualExtension(field.manual_on?.[item.package], version) &&
                      Object.hasOwn(field.display ?? {}, item.package),
                  )
                  .map((item) => item.package);
                for (const item of defaults) included.add(item);
                return { ...field, default: [...included].join(',') };
              }
              return field;
            }),
          },
    ),
  };
  const excluded = extensions
    .filter((item) => item.installed && !item.core && !included.has(item.package))
    .map((item) => item.name);
  return { prepared, excluded };
}

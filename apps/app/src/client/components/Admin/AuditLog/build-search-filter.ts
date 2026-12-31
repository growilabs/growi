import type { ISearchFilter, SupportedActionType } from '~/interfaces/activity';

type ActionSelection = {
  selectedActions: SupportedActionType[];
  availableActions: SupportedActionType[];
};

type BuildActivitySearchFilterArgs = ActionSelection & {
  dates: ISearchFilter['dates'];
  usernames: string[];
};

/**
 * Turn the action selection into the `actions` condition of a request, or
 * undefined (no condition) when every available action is selected. The list
 * and the export share it, so an export holds the activities the list shows.
 *
 * The server treats an absent `actions` filter as "match every activity", so
 * sending the full action list adds nothing but weight. Historically that list
 * was serialized into the GET query string and, for large action-group configs
 * (~145 actions), pushed the URL past common proxy header limits. `actions` is
 * therefore sent only when the selection is a strict subset; the all-selected
 * default (and the "clear" reset) omit it entirely.
 */
export const buildActionsFilter = ({
  selectedActions,
  availableActions,
}: ActionSelection): SupportedActionType[] | undefined => {
  const selectedSet = new Set<SupportedActionType>(selectedActions);
  const isAllSelected =
    availableActions.length > 0 &&
    availableActions.every((action) => selectedSet.has(action));

  return isAllSelected ? undefined : selectedActions;
};

export const buildActivitySearchFilter = ({
  selectedActions,
  availableActions,
  dates,
  usernames,
}: BuildActivitySearchFilterArgs): ISearchFilter => {
  const filter: ISearchFilter = { usernames, dates };

  const actions = buildActionsFilter({ selectedActions, availableActions });
  if (actions != null) {
    filter.actions = actions;
  }

  return filter;
};

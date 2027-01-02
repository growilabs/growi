import { endOfDay } from 'date-fns/endOfDay';
import { startOfDay } from 'date-fns/startOfDay';

import type { ISearchFilter, SupportedActionType } from '~/interfaces/activity';

type ActionSelection = {
  selectedActions: SupportedActionType[];
  availableActions: SupportedActionType[];
};

type BuildActivitySearchFilterArgs = ActionSelection & {
  startDate: Date | null;
  endDate: Date | null;
  usernames: string[];
};

/**
 * Turn the action selection into the `actions` condition of a request, or
 * undefined (no condition) when every available action is selected. The list
 * and the export share it, so both narrow the actions in the same way.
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

/**
 * Turn the selected days into the period of a request, both ends inclusive. A
 * start date alone covers that single day. The list and the export share it, so
 * both split the days in the time zone of the browser, which also displays the
 * date of each record.
 */
export const buildDateFilter = (
  startDate: Date | null,
  endDate: Date | null,
): { dateFrom?: Date; dateTo?: Date } => {
  if (startDate == null) {
    return {};
  }
  return {
    dateFrom: startOfDay(startDate),
    dateTo: endOfDay(endDate ?? startDate),
  };
};

export const buildActivitySearchFilter = ({
  selectedActions,
  availableActions,
  startDate,
  endDate,
  usernames,
}: BuildActivitySearchFilterArgs): ISearchFilter => {
  const filter: ISearchFilter = { usernames };

  const { dateFrom, dateTo } = buildDateFilter(startDate, endDate);
  if (dateFrom != null) {
    filter.dateFrom = dateFrom.toISOString();
  }
  if (dateTo != null) {
    filter.dateTo = dateTo.toISOString();
  }

  const actions = buildActionsFilter({ selectedActions, availableActions });
  if (actions != null) {
    filter.actions = actions;
  }

  return filter;
};

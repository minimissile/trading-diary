import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

const sourceStates = new Map<string, unknown>();

/** Keep source filters while its route is unmounted for the chart workspace. */
export function useChartSourceState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const readValue = (): T => {
    if (sourceStates.has(key)) return sourceStates.get(key) as T;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  };
  const [state, setState] = useState(() => ({ key, value: readValue() }));
  if (state.key !== key) setState({ key, value: readValue() });
  const setValue: Dispatch<SetStateAction<T>> = (update) => {
    setState((previous) => {
      const value = typeof update === 'function' ? (update as (value: T) => T)(previous.value) : update;
      return { key, value };
    });
  };
  // The cache is view state only; each mount reads its own source's last selection.
  // Persist in an effect so React's state updater stays pure.
  useEffect(() => {
    sourceStates.set(state.key, state.value);
  }, [state]);
  return [state.value, setValue];
}

({ command, target, tabs, state }) => {
  if (command && (!tabs.some(({ id }) => id === target.tabId) || tabs.some((tab) =>
    Object.keys(tab).some((key) => !['id', 'active', 'pinned'].includes(key))))) {
    throw new Error('Invalid tab snapshot');
  }
  return { state: { count: (state?.count ?? 0) + Number(Boolean(command)) } };
}

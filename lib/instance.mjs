export const instance = Number(process.env.VHUB_INSTANCE ?? (process.env.VHUB_SECOND === '1' ? 2 : 1));
if (![1, 2, 3].includes(instance)) throw new Error('Phiên VHUB phải là 1, 2 hoặc 3.');
export const debugPort = 9228 + instance - 1;

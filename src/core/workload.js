const { env: { ADD_WORKLOAD } = {} } = process.env;

export const workloadEnabled = ADD_WORKLOAD === true || ADD_WORKLOAD === 'true';

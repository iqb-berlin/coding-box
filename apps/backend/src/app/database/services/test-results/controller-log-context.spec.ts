import { controllerEndAnomaly } from './controller-log-context';

describe('controller end evidence', () => {
  const event = (parameter: string, ts: number) => ({ key: 'CONTROLLER', parameter, ts });

  it('distinguishes a missing end from an earlier end without changing the filter code', () => {
    const start = event('RUNNING', 2000);
    expect(controllerEndAnomaly([start])).toMatchObject({
      code: 'missing_termination', label: 'Kein Endereignis protokolliert'
    });
    expect(controllerEndAnomaly([start, event('TERMINATED', 1000)])).toMatchObject({
      code: 'missing_termination', label: 'Nach dem letzten Start laut Clientzeit ist kein Ende belegt'
    });
    expect(controllerEndAnomaly([start, event('TERMINATED_PAUSED', 3000)])).toBeUndefined();
  });

  it.each([0, 1000])('keeps an ambiguous end at %i separate', ts => {
    expect(controllerEndAnomaly([event('LOADING', 1000), event('TERMINATED', ts)])).toMatchObject({
      code: 'termination_order_unknown'
    });
  });
});

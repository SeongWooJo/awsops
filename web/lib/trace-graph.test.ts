import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/datasources', () => ({}));
vi.mock('@/lib/mcp-lambda-invoke', () => ({}));
import { buildInfraGraph } from './infra-topology';
import { buildTraceGraph, type InfraNodeLike } from './trace-graph';
import { mapTempoTrace, type TraceSpan } from './trace-source';

const account = '123456789012';
const region = 'ap-northeast-2';
const instanceA = 'i-0123456789abcdef0';
const instanceB = 'i-0fedcba9876543210';
const instanceRefA = 'ec2:@123456789012:ap-northeast-2:i-0123456789abcdef0';
const instanceRefB = 'ec2:@123456789012:ap-northeast-2:i-0fedcba9876543210';
const databaseRefA = 'rds:@123456789012:ap-northeast-2:orders';
const databaseRefB = 'rds:@123456789012:ap-northeast-2:billing';
const dbHostA = 'orders.cluster-abcdef.ap-northeast-2.rds.amazonaws.com';
const dbHostB = 'billing.cluster-fedcba.ap-northeast-2.rds.amazonaws.com';

function inventory(inventoryAccount = account, inventoryRegion = region): InfraNodeLike[] {
  return buildInfraGraph({
    resources: [
      { resource_type: 'ec2', resource_id: instanceA, account_id: inventoryAccount,
        region: inventoryRegion, data: { vpc_id: 'vpc-a' } },
      { resource_type: 'ec2', resource_id: instanceB, account_id: inventoryAccount,
        region: inventoryRegion, data: { vpc_id: 'vpc-a' } },
      { resource_type: 'rds', resource_id: 'orders', account_id: inventoryAccount,
        region: inventoryRegion, data: { vpc_id: 'vpc-a', endpoint_address: dbHostA } },
      { resource_type: 'rds', resource_id: 'billing', account_id: inventoryAccount,
        region: inventoryRegion, data: { vpc_id: 'vpc-a', endpoint_address: dbHostB } },
    ],
    vpcs: [], subnets: [], securityGroups: [],
  }).nodes;
}

function dbSpan(over: Partial<TraceSpan> = {}): TraceSpan {
  return {
    traceId: 'private-trace', spanId: 'query-a', service: 'checkout', kind: 'CLIENT',
    sourceId: 'tempo:7', accountId: account, region, hostId: instanceA,
    dbSystem: 'postgresql', dbHost: dbHostA,
    startMs: 1_794_000_000_000, durationMs: 5, ...over,
  };
}

describe('same-span EC2 and DB observations', () => {
  it('keeps A→DB1 and B→DB2 for one service without inventing cross-instance pairs', () => {
    const spans = [dbSpan(), dbSpan({ spanId: 'query-b', hostId: instanceB, dbHost: dbHostB })];
    const graph = buildTraceGraph(spans, [], inventory());
    expect(graph.nodes.filter(node => node.kind === 'service')).toHaveLength(1);
    const queries = graph.edges.filter(edge => edge.rel === 'queries');
    expect(queries).toHaveLength(2);
    const observations = queries.flatMap(edge => edge.meta.instance_observations ?? []);
    expect(observations.map(pair => [pair.instance_ref, pair.database_ref])).toEqual([
      [instanceRefA, databaseRefA],
      [instanceRefB, databaseRefB],
    ]);
    expect(observations[0]).toMatchObject({
      instance_id: instanceA, instance_ref: instanceRefA, database_ref: databaseRefA,
      account, region, db_host: dbHostA, observed_at_ms: 1_794_000_000_000,
      source_id: 'tempo:7', provenance: 'trace_span',
    });
    expect(observations[0].correlation_id).toMatch(/^[0-9a-f]{64}$/);
    expect(observations[0].correlation_id).not.toBe(observations[1].correlation_id);
    expect(JSON.stringify(observations)).not.toContain('private-trace');
    expect(buildTraceGraph([...spans].reverse(), [], inventory()).edges
      .flatMap(edge => edge.meta.instance_observations ?? [])
      .map(pair => pair.correlation_id).sort())
      .toEqual(observations.map(pair => pair.correlation_id).sort());
  });

  it.each([
    { cloudResourceId: `arn:aws:ec2:${region}:${account}:instance/${instanceA}` },
    { hostId: instanceA },
    { serviceInstanceId: instanceA },
  ])('joins each valid allowlisted identity claim only within its scope: %j', claims => {
    const graph = buildTraceGraph([dbSpan({ hostId: undefined, ...claims })], [], inventory());
    expect(graph.edges[0].meta.instance_observations).toHaveLength(1);
    expect(graph.edges[0].meta.instance_observations?.[0]).toMatchObject({
      instance_id: instanceA, instance_ref: instanceRefA, database_ref: databaseRefA,
    });
  });

  it('resolves host self inventory only against the configured actual host account', () => {
    const graph = buildTraceGraph([dbSpan()], [], inventory('self'), account);
    expect(graph.edges[0].meta.instance_observations?.[0]).toMatchObject({
      instance_id: instanceA, instance_ref: `ec2:@self:${region}:${instanceA}`,
      database_ref: 'rds:@self:ap-northeast-2:orders', account,
    });
    expect(buildTraceGraph([dbSpan()], [], inventory('self')).edges[0].meta)
      .not.toHaveProperty('instance_observations');
    expect(buildTraceGraph([dbSpan()], [], inventory('self'), '999999999999').edges[0].meta)
      .not.toHaveProperty('instance_observations');
  });

  it.each([
    ['missing identity', { hostId: undefined }],
    ['missing account', { accountId: undefined }],
    ['self claim without actual account', { accountId: 'self' }],
    ['missing region', { region: undefined }],
    ['unknown instance', { hostId: 'i-11111111111111111' }],
    ['invalid instance ID', { hostId: 'checkout-prod' }],
    ['ARN account conflicts with resource account', {
      cloudResourceId: `arn:aws:ec2:${region}:999999999999:instance/${instanceA}`,
    }],
    ['ARN region conflicts with resource region', {
      cloudResourceId: `arn:aws:ec2:us-east-1:${account}:instance/${instanceA}`,
    }],
    ['identity claims disagree', { serviceInstanceId: instanceB }],
    ['DB name prefix is not an exact endpoint', { dbHost: 'orders' }],
    ['wrong account', { accountId: '999999999999' }],
    ['wrong region', { region: 'us-east-1' }],
    ['invalid observation time', { startMs: Number.NaN }],
  ] as const)('keeps service→DB and instance unknown for %s', (_name, over) => {
    const graph = buildTraceGraph([dbSpan(over)], [], inventory(), account);
    expect(graph.edges.filter(edge => edge.rel === 'queries')).toHaveLength(1);
    expect(graph.edges[0].meta).not.toHaveProperty('instance_observations');
    // A claimed instance that cannot be bound is disclosed; an absent/non-EC2 claim is not evidence.
    expect(graph.edges[0].meta.instance_observations_unbound)
      .toBe(/missing identity|invalid instance ID/.test(_name) ? undefined : 1);
    expect(graph).not.toHaveProperty('instanceObservationDrops');
  });

  it('binds Tempo nanosecond spans at whole-millisecond observation time', () => {
    const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
    const [span] = mapTempoTrace('00112233445566778899aabbccddeeff', { batches: [{
      resource: { attributes: [attr('service.name', 'checkout'), attr('cloud.account.id', account),
        attr('cloud.region', region), attr('host.id', instanceA)] },
      scopeSpans: [{ spans: [{ spanId: '1122334455667788', kind: 3,
        startTimeUnixNano: '1762000000123456789', endTimeUnixNano: '1762000000128456789',
        attributes: [attr('db.system', 'postgresql'), attr('server.address', dbHostA)] }] }],
    }] });
    const graph = buildTraceGraph([span], [], inventory(), account);
    expect(graph.edges[0].meta.instance_observations?.[0]).toMatchObject({
      instance_ref: instanceRefA, observed_at_ms: 1_762_000_000_123, first_observed_at_ms: 1_762_000_000_123,
    });
    expect(graph.edges[0].meta).not.toHaveProperty('instance_observations_unbound');
  });

  it('rejects duplicate matching instance or endpoint inventory identities', () => {
    for (const kind of ['ec2', 'rds']) {
      const nodes = inventory();
      const duplicate = nodes.find(node => node.kind === kind)!;
      const graph = buildTraceGraph([dbSpan()], [], [...nodes, { ...duplicate, id: duplicate.id + '-duplicate' }]);
      expect(graph.edges[0].meta).not.toHaveProperty('instance_observations');
    }
  });

  it('does not let same-name endpoints in another scope invalidate or supply a pair', () => {
    const nodes = [...inventory(), ...inventory('999999999999'), ...inventory(account, 'us-east-1')];
    const graph = buildTraceGraph([dbSpan()], [], nodes);
    expect(graph.edges[0].meta.instance_observations?.[0]).toMatchObject({
      instance_ref: instanceRefA, database_ref: databaseRefA,
    });
    const local = inventory().filter(node => node.kind !== 'rds');
    expect(buildTraceGraph([dbSpan()], [], [...local, ...inventory('999999999999')])
      .edges[0].meta).not.toHaveProperty('instance_observations');
  });

  it('preserves graph identities, Kubernetes placement and sampled counts', () => {
    const withIdentity = dbSpan({ k8sNamespace: 'shop', k8sDeployment: 'checkout' });
    const graph = buildTraceGraph([withIdentity, withIdentity], [], inventory());
    const noIdentity = buildTraceGraph([{ ...withIdentity, hostId: undefined }], [], inventory());
    expect(graph.nodes.map(node => node.id)).toEqual(noIdentity.nodes.map(node => node.id));
    expect(graph.edges.map(edge => [edge.source, edge.target, edge.rel]))
      .toEqual(noIdentity.edges.map(edge => [edge.source, edge.target, edge.rel]));
    expect(graph.edges.find(edge => edge.rel === 'queries')?.meta).toMatchObject({
      spanCount: 1, metricCount: 0,
    });
    expect(graph.edges.find(edge => edge.rel === 'queries')?.meta.instance_observations).toHaveLength(1);
    expect(graph.edges.find(edge => edge.rel === 'runs_on')?.meta)
      .not.toHaveProperty('instance_observations');
  });

  const fleetId = (index: number) => `i-${index.toString(16).padStart(17, '0')}`;
  const fleet = (count: number): InfraNodeLike[] => buildInfraGraph({
    resources: [
      ...Array.from({ length: count }, (_, index) => ({ resource_type: 'ec2', resource_id: fleetId(index),
        account_id: account, region, data: { vpc_id: 'vpc-a' } })),
      { resource_type: 'rds', resource_id: 'orders', account_id: account,
        region, data: { vpc_id: 'vpc-a', endpoint_address: dbHostA } },
    ],
    vpcs: [], subnets: [], securityGroups: [],
  }).nodes;

  it('discloses omitted distinct pairs when a service→DB pair list reaches its cap', () => {
    const spans = Array.from({ length: 201 }, (_, index) =>
      dbSpan({ spanId: `query-${index}`, hostId: fleetId(index) }));
    const graph = buildTraceGraph([...spans, spans[200], { ...spans[200], spanId: 'again' }], [], fleet(201));
    expect(graph.edges[0].meta.spanCount).toBe(202);
    expect(graph.edges[0].meta.instance_observations).toHaveLength(200);
    expect(graph.edges[0].meta.instance_observations_omitted).toBe(1);
  });

  it('dedupes repeated spans per instance/database pair so a chatty instance cannot hide another', () => {
    const chatty = Array.from({ length: 500 }, (_, index) =>
      dbSpan({ spanId: `a-${index}`, startMs: 1_794_000_000_000 + index }));
    const quiet = dbSpan({ spanId: 'b-only', hostId: instanceB, startMs: 1_794_000_000_100 });
    const graph = buildTraceGraph([...chatty, quiet], [], inventory());
    const queries = graph.edges.filter(edge => edge.rel === 'queries');
    expect(queries).toHaveLength(1);
    expect(queries[0].meta.spanCount).toBe(501);
    expect(queries[0].meta).not.toHaveProperty('instance_observations_omitted');
    const observations = queries[0].meta.instance_observations!;
    expect(observations.map(pair => [pair.instance_ref, pair.database_ref])).toEqual([
      [instanceRefA, databaseRefA], [instanceRefB, databaseRefA],
    ]);
    expect(observations[0]).toMatchObject({
      first_observed_at_ms: 1_794_000_000_000, observed_at_ms: 1_794_000_000_499, observation_count: 500,
    });
    expect(observations[1]).toMatchObject({
      instance_id: instanceB, first_observed_at_ms: 1_794_000_000_100,
      observed_at_ms: 1_794_000_000_100, observation_count: 1,
    });
    // The representative correlation names the latest span, independent of input order.
    const reversed = buildTraceGraph([quiet, ...[...chatty].reverse()], [], inventory())
      .edges[0].meta.instance_observations!;
    expect(reversed.find(pair => pair.instance_ref === instanceRefA)).toEqual(observations[0]);
  });

  it.each(['SERVER', 'PRODUCER', 'CONSUMER', 'INTERNAL', 'UNSPECIFIED'])(
    'keeps service→DB but emits no instance observation for a %s db span', kind => {
      const graph = buildTraceGraph([dbSpan({ kind })], [], inventory());
      const queries = graph.edges.filter(edge => edge.rel === 'queries');
      expect(queries).toHaveLength(1);
      expect(queries[0].meta).toMatchObject({ spanCount: 1, metricCount: 0 });
      expect(queries[0].meta).not.toHaveProperty('instance_observations');
      expect(queries[0].meta).not.toHaveProperty('instance_observations_unbound');
    });
});

describe('source-aggregated rows and service-graph connection types', () => {
  const svc = (graph: ReturnType<typeof buildTraceGraph>, name: string) =>
    graph.nodes.find(node => node.kind === 'service' && node.label === name);

  it('counts an aggregate row as its weight on nodes, DB edges, pods and instance pairs', () => {
    const graph = buildTraceGraph([dbSpan({
      weight: 40, firstStartMs: 1_793_999_000_000, status: 'error', durationMs: 120,
      k8sNamespace: 'shop', k8sDeployment: 'checkout', k8sPods: ['checkout-a', 'checkout-b'],
    })], [], inventory());
    expect(svc(graph, 'checkout')?.meta).toMatchObject({ spanCount: 40, errorSpanCount: 40, sampledDurationMs: 120 });
    const query = graph.edges.find(edge => edge.rel === 'queries')!;
    expect(query.meta.spanCount).toBe(40);
    expect(query.meta.instance_observations?.[0]).toMatchObject({
      observation_count: 40, first_observed_at_ms: 1_793_999_000_000, observed_at_ms: 1_794_000_000_000,
    });
    expect(graph.edges.find(edge => edge.rel === 'runs_on')?.meta.spanCount).toBe(40);
    expect(graph.nodes.find(node => node.kind === 'workload')?.meta.pods).toEqual(['checkout-a', 'checkout-b']);
  });

  it('draws source-counted span pairs as span evidence on the same service nodes, never as self-loops', () => {
    const identity = { sourceId: 'clickhouse:3', environment: 'prod' };
    const graph = buildTraceGraph(
      [dbSpan({ sourceId: 'clickhouse:3', environment: 'prod', accountId: undefined, region: undefined, weight: 5 })],
      [
        { client: 'frontend', server: 'checkout', count: 17, evidence: 'trace', rel: 'calls',
          clientIdentity: identity, serverIdentity: identity },
        { client: 'worker', server: 'checkout', count: 3, evidence: 'trace', rel: 'linked',
          clientIdentity: identity, serverIdentity: identity },
        { client: 'checkout', server: 'checkout', count: 9, evidence: 'trace', rel: 'calls',
          clientIdentity: identity, serverIdentity: identity },
      ], []);
    const checkout = svc(graph, 'checkout')!;
    expect(graph.nodes.filter(node => node.label === 'checkout')).toHaveLength(1);
    const calls = graph.edges.find(edge => edge.rel === 'calls')!;
    expect(calls).toMatchObject({ source: svc(graph, 'frontend')!.id, target: checkout.id,
      meta: { spanCount: 17, metricCount: 0 } });
    expect(graph.edges.find(edge => edge.rel === 'linked')?.meta.spanCount).toBe(3);
    expect(graph.edges.some(edge => edge.source === edge.target)).toBe(false);
    expect(graph.orphanSpans).toBe(0);
  });

  it('draws only service calls from metrics; database, queue and virtual-node rows are not services', () => {
    const graph = buildTraceGraph([], [
      { client: 'review', server: 'reviews', count: 10, connectionType: 'database' },
      { client: 'order', server: 'orders-topic', count: 4, connectionType: 'messaging_system' },
      { client: 'user', server: 'payment', count: 6, connectionType: 'virtual_node' },
      { client: 'payment', server: 'ledger', count: 2 },
      { client: 'pricing', server: 'catalog', count: 3, connectionType: 'unknown' },
    ], []);
    expect(graph.nodes.map(node => node.label).sort()).toEqual(['catalog', 'ledger', 'payment', 'pricing']);
    expect(graph.nodes.every(node => node.kind === 'service')).toBe(true);
    expect(graph.edges.map(edge => edge.meta.metricCount).sort()).toEqual([2, 3]);
    expect(graph.nonServiceMetricCalls).toBe(3);
    expect(svc(graph, 'payment')?.meta.metricCount).toBe(2);
  });

  it('keeps the cloud.resource_id veto for the aggregate unbindable marker and caps merged pods', () => {
    const vetoed = buildTraceGraph([dbSpan({ cloudResourceId: 'unbindable', weight: 3 })], [], inventory());
    const query = vetoed.edges.find(edge => edge.rel === 'queries')!;
    expect(query.meta.instance_observations).toBeUndefined();
    expect(query.meta.instance_observations_unbound).toBe(3);
    const pods = Array.from({ length: 30 }, (_, i) => `pod-${i}`);
    const graph = buildTraceGraph([
      dbSpan({ spanId: 'a', k8sNamespace: 'shop', k8sDeployment: 'checkout', k8sPods: pods }),
      dbSpan({ spanId: 'b', k8sNamespace: 'shop', k8sDeployment: 'checkout', k8sPods: pods.map(p => `${p}-x`) }),
    ], [], inventory());
    expect(graph.nodes.find(node => node.kind === 'workload')?.meta.pods).toHaveLength(50);
  });
});

describe('Aurora cluster and RDS Proxy endpoint binding', () => {
  const writer = 'shop.cluster-abc.ap-northeast-2.rds.amazonaws.com';
  const reader = 'shop.cluster-ro-abc.ap-northeast-2.rds.amazonaws.com';
  const proxyHost = 'shop-proxy.proxy-abc.ap-northeast-2.rds.amazonaws.com';
  const nodes = buildInfraGraph({
    resources: [
      { resource_type: 'ec2', resource_id: instanceA, account_id: account, region, data: { vpc_id: 'vpc-a' } },
      { resource_type: 'rds_cluster', resource_id: 'shop', account_id: account, region,
        data: { vpc_security_groups: [{ VpcSecurityGroupId: 'sg-1' }], endpoint: writer, reader_endpoint: reader,
          custom_endpoints: ['shop-analytics.cluster-custom-abc.ap-northeast-2.rds.amazonaws.com'] } },
      { resource_type: 'rds_proxy', resource_id: 'shop-proxy', account_id: account, region,
        data: { vpc_id: 'vpc-a', endpoint: proxyHost } },
    ],
    vpcs: [], subnets: [], securityGroups: [],
  }).nodes;
  const clusterRef = 'rds_cluster:@123456789012:ap-northeast-2:shop';
  const proxyRef = 'rds_proxy:@123456789012:ap-northeast-2:shop-proxy';

  it.each([[writer, clusterRef], [reader, clusterRef],
    ['shop-analytics.cluster-custom-abc.ap-northeast-2.rds.amazonaws.com', clusterRef], [proxyHost, proxyRef]])(
    'binds db host %s to its cluster or proxy node', (host, ref) => {
      const graph = buildTraceGraph([dbSpan({ dbHost: host })], [], nodes, account);
      const db = graph.nodes.find(node => node.kind === 'db')!;
      expect(db.meta.infra_ref).toBe(ref);
      const pairs = graph.edges.flatMap(edge => edge.meta.instance_observations ?? []);
      expect(pairs.map(pair => pair.database_ref)).toEqual([ref]);
    });
});

describe('dependencies outside the traced services (S3, external services)', () => {
  const client = (over: Partial<TraceSpan>): TraceSpan => ({
    traceId: 't', spanId: Math.random().toString(16).slice(2), service: 'api', kind: 'CLIENT',
    startMs: 1, durationMs: 1, sourceId: 'tempo:1', environment: 'prod', ...over,
  });

  it('draws an S3 AWS SDK call as a bucket node bound to the host inventory', () => {
    const graph = buildTraceGraph([
      client({ rpcSystem: 'aws-api', rpcService: 'S3', awsS3Bucket: 'Media-Bucket', weight: 3 }),
      client({ rpcSystem: 'aws-api', rpcService: 'S3', awsS3Bucket: 'media-bucket', status: 'error' }),
      client({ rpcSystem: 'aws-api', rpcService: 'S3', awsS3Bucket: 'not-in-inventory' }),
      client({ rpcSystem: 'aws-api', rpcService: 'Sqs', serverAddress: 'sqs.ap-northeast-2.amazonaws.com' }),
    ], [], [], account, { s3Buckets: new Set(['media-bucket']) });
    const buckets = graph.nodes.filter(n => n.kind === 's3');
    expect(buckets.map(n => n.label).sort()).toEqual(['media-bucket', 'not-in-inventory']);
    const media = buckets.find(n => n.label === 'media-bucket')!;
    expect(media.meta).toMatchObject({ bucket: 'media-bucket', inventory_ref: 's3:media-bucket', spanCount: 4, errorSpanCount: 1 });
    expect(buckets.find(n => n.label === 'not-in-inventory')!.meta.inventory_ref).toBeUndefined();
    // Other AWS SDK calls are neither S3 nor external services.
    expect(graph.nodes.some(n => n.kind === 'external')).toBe(false);
    expect(graph.edges.find(e => e.target === media.id)).toMatchObject({ rel: 'calls', meta: { spanCount: 4 } });
  });

  it('draws other outbound peers as one external node per host, with path templates and no noise', () => {
    const graph = buildTraceGraph([
      client({ serverAddress: 'api.vendor.example', serverPort: 443, urlPath: '/v2/{id}/run', weight: 5 }),
      client({ serverAddress: 'API.vendor.example.', urlPath: '/v2/{id}/status', status: 'error' }),
      client({ serverAddress: '203.0.113.7', serverPort: 8080, urlPath: '/api/chat' }),
      client({ serverAddress: '169.254.169.254', urlPath: '/latest/api/token' }),
      client({ serverAddress: '127.0.0.1', urlPath: '/health' }),
      client({ serverAddress: 'collector', urlPath: '/v1/metrics' }),
      client({ serverAddress: 'db.internal', dbSystem: 'postgresql' }),
      client({ kind: 'SERVER', serverAddress: 'api.example' }),
    ], [], []);
    const external = graph.nodes.filter(n => n.kind === 'external');
    expect(external.map(n => n.label).sort()).toEqual(['203.0.113.7:8080', 'api.vendor.example']);
    const vendor = external.find(n => n.label === 'api.vendor.example')!;
    expect(vendor.meta).toMatchObject({ host: 'api.vendor.example', port: null, spanCount: 6, errorSpanCount: 1,
      paths: [{ path: '/v2/{id}/run', count: 5, errors: 0 }, { path: '/v2/{id}/status', count: 1, errors: 1 }] });
  });

  it('labels an external node with peer.service when the caller declares one', () => {
    const graph = buildTraceGraph([client({ serverAddress: 'api.vendor.example', peerService: 'vendor-jobs' })], [], []);
    expect(graph.nodes.find(n => n.kind === 'external')).toMatchObject({ label: 'vendor-jobs', meta: { host: 'api.vendor.example' } });
  });

  it('edge-only aggregate rows draw edges without adding to the service totals', () => {
    const graph = buildTraceGraph([
      client({ kind: 'INTERNAL', status: 'unset', weight: 10, durationMs: 500 }),
      client({ dbSystem: 'postgresql', dbHost: 'db.internal', weight: 4, edgeOnly: true }),
      client({ serverAddress: 'api.vendor.example', weight: 2, edgeOnly: true, status: 'error' }),
    ], [], []);
    const service = graph.nodes.find(n => n.kind === 'service')!;
    expect(service.meta).toMatchObject({ spanCount: 10, errorSpanCount: 0, sampledDurationMs: 500 });
    expect(graph.edges.map(e => [e.rel, e.meta.spanCount]).sort()).toEqual([['calls', 2], ['queries', 4]]);
  });
});

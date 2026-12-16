import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { Repository, DataSource, In, LessThan } from 'typeorm';
import { NatLog } from './entities/nat-log.entity';
import { NatLogSource } from './entities/nat-log-source.entity';
import { Customer } from '../customers/entities/customer.entity';
import { Subscription } from '../subscriptions/entities/subscription.entity';
import { NasService } from '../nas/nas.service';
import { SystemService } from '../system/system.service';

interface ParsedNat {
  rawRecord: string;
  parseStatus: 'PARSED' | 'PARTIAL' | 'UNPARSED';
  timestamp: Date;
  protocol?: string;
  srcIp?: string;
  srcPort?: number;
  dstIp?: string;
  dstPort?: number;
  translatedIp?: string;
  translatedPort?: number;
  interfaceIn?: string;
  interfaceOut?: string;
  natRule?: string;
  action?: string;
}

interface RadiusSessionRow {
  acctsessionid: string;
  username: string;
  framedipaddress: string;
  nasipaddress?: string;
  acctstarttime: string | Date;
  acctstoptime?: string | Date | null;
  acctinputoctets?: number | string;
  acctoutputoctets?: number | string;
}

@Injectable()
export class NocService {
  private readonly logger = new Logger(NocService.name);

  constructor(
    @InjectRepository(NatLog)
    private readonly natLogRepo: Repository<NatLog>,
    @InjectRepository(NatLogSource)
    private readonly sourceRepo: Repository<NatLogSource>,
    @InjectRepository(Customer)
    private readonly customerRepo: Repository<Customer>,
    @InjectRepository(Subscription)
    private readonly subscriptionRepo: Repository<Subscription>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly nasService: NasService,
    private readonly systemService: SystemService,
  ) {}

  // ==================== PARSING ====================

  private parseTimestamp(input?: string | Date, fallback?: Date): Date {
    if (input instanceof Date && !isNaN(input.getTime())) return input;
    if (typeof input === 'string' && input.trim()) {
      const normalized = input.trim().replace(' ', 'T');
      const d = new Date(normalized);
      if (!isNaN(d.getTime())) return d;
    }
    return fallback || new Date();
  }

  private toInt(v: any): number | undefined {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }

  private parseMikrotikLine(line: string, fallbackTime: Date): ParsedNat {
    const rawRecord = line.trim();
    const parsed: ParsedNat = {
      rawRecord,
      parseStatus: 'PARTIAL',
      timestamp: fallbackTime,
    };

    // Timestamp (e.g. 2026-12-15 10:22:31 or ISO)
    const tsMatch = rawRecord.match(/(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/);
    if (tsMatch) parsed.timestamp = this.parseTimestamp(tsMatch[1], fallbackTime);

    // Protocol
    const protoMatch =
      rawRecord.match(/\bproto\s+([A-Z0-9]+)/i) ||
      rawRecord.match(/\b(TCP|UDP|ICMP|GRE|ESP|SCTP)\b/i);
    if (protoMatch) parsed.protocol = protoMatch[1].toUpperCase();

    // srcIp:srcPort->dstIp:dstPort
    const flowMatch = rawRecord.match(
      /(\d{1,3}(?:\.\d{1,3}){3}):(\d+)\s*->\s*(\d{1,3}(?:\.\d{1,3}){3}):(\d+)/,
    );
    if (flowMatch) {
      parsed.srcIp = flowMatch[1];
      parsed.srcPort = this.toInt(flowMatch[2]);
      parsed.dstIp = flowMatch[3];
      parsed.dstPort = this.toInt(flowMatch[4]);
    }

    // NAT (preIp:prePort->postIp:postPort)
    const natParenMatch = rawRecord.match(
      /NAT\s*\(\s*(\d{1,3}(?:\.\d{1,3}){3}):(\d+)\s*->\s*(\d{1,3}(?:\.\d{1,3}){3}):(\d+)\s*\)/i,
    );
    if (natParenMatch) {
      parsed.translatedIp = natParenMatch[3];
      parsed.translatedPort = this.toInt(natParenMatch[4]);
    } else {
      const toAddrMatch = rawRecord.match(/\bto-addresses=(\d{1,3}(?:\.\d{1,3}){3})(?::(\d+))?/i);
      if (toAddrMatch) {
        parsed.translatedIp = toAddrMatch[1];
        parsed.translatedPort = this.toInt(toAddrMatch[2]);
      }
    }

    const inMatch = rawRecord.match(/\bin:([^\s,]+)/i);
    if (inMatch) parsed.interfaceIn = inMatch[1];
    const outMatch = rawRecord.match(/\bout:([^\s,]+)/i);
    if (outMatch) parsed.interfaceOut = outMatch[1];

    const actionMatch = rawRecord.match(/\b(nat-src|nat-dst|accept|drop|reject|masquerade)\b/i);
    if (actionMatch) parsed.action = actionMatch[1].toLowerCase();

    if (parsed.srcIp && parsed.dstIp) {
      parsed.parseStatus = 'PARSED';
    }

    return parsed;
  }

  private parseCsvLine(line: string, fallbackTime: Date): ParsedNat {
    const rawRecord = line.trim();
    const cols = rawRecord.split(',').map((c) => c.trim());
    const isHeader = cols[0]?.toLowerCase().includes('time') || cols[0]?.toLowerCase() === 'timestamp';
    if (isHeader || cols.length < 5) {
      return { rawRecord, parseStatus: 'UNPARSED', timestamp: fallbackTime };
    }

    // timestamp,srcIp,srcPort,dstIp,dstPort,protocol,translatedIp,translatedPort
    const [ts, srcIp, srcPort, dstIp, dstPort, proto, tIp, tPort] = cols;
    return {
      rawRecord,
      parseStatus: srcIp && dstIp ? 'PARSED' : 'PARTIAL',
      timestamp: this.parseTimestamp(ts, fallbackTime),
      srcIp: srcIp || undefined,
      srcPort: this.toInt(srcPort),
      dstIp: dstIp || undefined,
      dstPort: this.toInt(dstPort),
      protocol: proto ? proto.toUpperCase() : undefined,
      translatedIp: tIp || undefined,
      translatedPort: this.toInt(tPort),
    };
  }

  private parseJsonRecord(rec: any, fallbackTime: Date): ParsedNat {
    const rawRecord = typeof rec?.rawRecord === 'string'
      ? rec.rawRecord
      : JSON.stringify(rec);
    const srcIp = rec.srcIp || rec.src_ip || rec.sourceIp;
    const dstIp = rec.dstIp || rec.dst_ip || rec.destinationIp;
    return {
      rawRecord,
      parseStatus: srcIp && dstIp ? 'PARSED' : 'PARTIAL',
      timestamp: this.parseTimestamp(rec.timestamp || rec.time || rec.eventTime, fallbackTime),
      protocol: rec.protocol ? String(rec.protocol).toUpperCase() : undefined,
      srcIp,
      srcPort: this.toInt(rec.srcPort ?? rec.src_port),
      dstIp,
      dstPort: this.toInt(rec.dstPort ?? rec.dst_port),
      translatedIp: rec.translatedIp || rec.translated_ip || rec.natSrcIp,
      translatedPort: this.toInt(rec.translatedPort ?? rec.translated_port ?? rec.natSrcPort),
      interfaceIn: rec.interfaceIn || rec.inInterface,
      interfaceOut: rec.interfaceOut || rec.outInterface,
      natRule: rec.natRule || rec.rule,
      action: rec.action,
    };
  }

  private parseRecords(dto: any, fallbackTime: Date): ParsedNat[] {
    const records: ParsedNat[] = [];
    const format = String(dto?.format || 'AUTO').toUpperCase();

    if (Array.isArray(dto?.records)) {
      for (const rec of dto.records) {
        if (typeof rec === 'string') {
          records.push(
            format === 'CSV'
              ? this.parseCsvLine(rec, fallbackTime)
              : this.parseMikrotikLine(rec, fallbackTime),
          );
        } else if (rec && typeof rec === 'object') {
          records.push(this.parseJsonRecord(rec, fallbackTime));
        }
      }
    }

    if (Array.isArray(dto?.rawLines)) {
      for (const line of dto.rawLines) {
        if (typeof line !== 'string' || !line.trim()) continue;
        records.push(
          format === 'CSV' || line.includes(',') && !line.includes('proto')
            ? this.parseCsvLine(line, fallbackTime)
            : this.parseMikrotikLine(line, fallbackTime),
        );
      }
    }

    if (typeof dto?.raw === 'string' && dto.raw.trim()) {
      const lines = dto.raw.split(/\r?\n/).filter((l: string) => l.trim());
      for (const line of lines) {
        records.push(
          format === 'CSV'
            ? this.parseCsvLine(line, fallbackTime)
            : this.parseMikrotikLine(line, fallbackTime),
        );
      }
    }

    return records;
  }

  // ==================== RADIUS CORRELATION ====================

  private getCorrelationWindowSeconds(): number {
    const n = Number(process.env.NOC_CORRELATION_WINDOW_SECONDS || 300);
    return Number.isFinite(n) && n > 0 ? n : 300;
  }

  private async loadRadiusSessionsForIps(
    ips: string[],
    minTime: Date,
    maxTime: Date,
  ): Promise<{ available: boolean; sessions: RadiusSessionRow[]; error?: string }> {
    if (!ips.length) return { available: true, sessions: [] };

    const windowMs = this.getCorrelationWindowSeconds() * 1000;
    const start = new Date(minTime.getTime() - windowMs);
    const end = new Date(maxTime.getTime() + windowMs);
    const placeholders = ips.map(() => '?').join(',');

    try {
      const rows: RadiusSessionRow[] = await this.dataSource.query(
        `SELECT acctsessionid, username, framedipaddress, nasipaddress,
                acctstarttime, acctstoptime, acctinputoctets, acctoutputoctets
         FROM radacct
         WHERE framedipaddress IN (${placeholders})
           AND acctstarttime <= ?
           AND (acctstoptime IS NULL OR acctstoptime >= ?)`,
        [...ips, end, start],
      );
      return { available: true, sessions: rows || [] };
    } catch (err: any) {
      this.logger.warn(`RADIUS radacct unavailable for correlation: ${err.message}`);
      return { available: false, sessions: [], error: err.message };
    }
  }

  private correlateRecord(
    rec: ParsedNat,
    sessions: RadiusSessionRow[],
    radiusAvailable: boolean,
  ): {
    matchStatus: 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';
    matchedUsername?: string;
    acctSessionId?: string;
    ambiguityReason?: string;
    matchCandidates?: any;
  } {
    const ip = rec.srcIp || rec.translatedIp;
    if (!ip) {
      return { matchStatus: 'UNMATCHED', ambiguityReason: 'No IP address present in parsed record' };
    }

    if (!radiusAvailable) {
      return {
        matchStatus: 'UNMATCHED',
        ambiguityReason: 'RADIUS accounting source (radacct) unavailable at ingest time',
      };
    }

    const windowMs = this.getCorrelationWindowSeconds() * 1000;
    const ts = rec.timestamp.getTime();

    const candidates = sessions.filter((s) => {
      if (s.framedipaddress !== ip) return false;
      const start = new Date(s.acctstarttime).getTime();
      const stop = s.acctstoptime ? new Date(s.acctstoptime).getTime() : Infinity;
      return start - windowMs <= ts && stop + windowMs >= ts;
    });

    if (candidates.length === 0) {
      return {
        matchStatus: 'UNMATCHED',
        ambiguityReason: `No RADIUS session covers IP ${ip} at ${rec.timestamp.toISOString()}`,
      };
    }

    if (candidates.length === 1) {
      return {
        matchStatus: 'MATCHED',
        matchedUsername: candidates[0].username,
        acctSessionId: candidates[0].acctsessionid,
      };
    }

    return {
      matchStatus: 'AMBIGUOUS',
      ambiguityReason: `Multiple (${candidates.length}) RADIUS sessions overlap for IP ${ip} at ${rec.timestamp.toISOString()}`,
      matchCandidates: candidates.map((c) => ({
        username: c.username,
        acctSessionId: c.acctsessionid,
        framedIp: c.framedipaddress,
        start: c.acctstarttime,
        stop: c.acctstoptime,
      })),
    };
  }

  // ==================== SOURCES & INGESTION ====================

  async listSources() {
    const sources = await this.sourceRepo.find({ order: { name: 'ASC' } });
    const now = Date.now();
    return {
      sources: sources.map((s) => {
        const interval = (s.expectedIntervalSeconds || 300) * 1000;
        const stale =
          !s.lastSeenAt || now - new Date(s.lastSeenAt).getTime() > interval * 2;
        return {
          ...s,
          effectiveHealthy: !!s.isHealthy && !stale && !s.lastError,
        };
      }),
    };
  }

  async createSource(dto: any) {
    if (!dto?.name) throw new BadRequestException('Source name is required');
    const source = this.sourceRepo.create({
      name: dto.name,
      format: dto.format || 'MIKROTIK_SYSLOG',
      nasId: dto.nasId,
      expectedIntervalSeconds: Number(dto.expectedIntervalSeconds || 300),
      retentionDays: dto.retentionDays ? Number(dto.retentionDays) : undefined,
    });
    return this.sourceRepo.save(source);
  }

  async updateSource(id: number, dto: any) {
    const source = await this.sourceRepo.findOne({ where: { id } });
    if (!source) throw new NotFoundException('NAT log source not found');
    Object.assign(source, dto);
    return this.sourceRepo.save(source);
  }

  private async resolveSource(dto: any, nasId?: number): Promise<NatLogSource> {
    if (dto?.sourceId) {
      const src = await this.sourceRepo.findOne({ where: { id: Number(dto.sourceId) } });
      if (!src) throw new NotFoundException('NAT log source not found');
      return src;
    }

    const effectiveNasId = nasId ?? dto?.nasId;
    if (effectiveNasId) {
      let src = await this.sourceRepo.findOne({ where: { nasId: Number(effectiveNasId) } });
      if (!src) {
        src = await this.sourceRepo.save(
          this.sourceRepo.create({
            name: `NAS-${effectiveNasId}-NAT`,
            format: dto?.format || 'MIKROTIK_SYSLOG',
            nasId: Number(effectiveNasId),
          }),
        );
      }
      return src;
    }

    let fallback = await this.sourceRepo.findOne({ where: { name: 'DEFAULT_NAT_SOURCE' } });
    if (!fallback) {
      fallback = await this.sourceRepo.save(
        this.sourceRepo.create({
          name: 'DEFAULT_NAT_SOURCE',
          format: dto?.format || 'MIKROTIK_SYSLOG',
        }),
      );
    }
    return fallback;
  }

  async ingest(dto: any) {
    const source = await this.resolveSource(dto);
    const receivedAt = dto?.receivedAt ? this.parseTimestamp(dto.receivedAt) : new Date();
    const parsedList = this.parseRecords(dto, receivedAt);

    if (!parsedList.length) {
      throw new BadRequestException('No NAT log records or raw lines provided');
    }

    const ips = Array.from(
      new Set(
        parsedList
          .map((r) => r.srcIp || r.translatedIp)
          .filter((v): v is string => !!v),
      ),
    );

    const minTime = new Date(Math.min(...parsedList.map((r) => r.timestamp.getTime())));
    const maxTime = new Date(Math.max(...parsedList.map((r) => r.timestamp.getTime())));

    const { available, sessions, error } = await this.loadRadiusSessionsForIps(
      ips,
      minTime,
      maxTime,
    );

    const entities: NatLog[] = [];
    const usernamesToResolve = new Set<string>();
    const matchedDrafts = parsedList.map((rec) => {
      const corr = this.correlateRecord(rec, sessions, available);
      if (corr.matchedUsername) usernamesToResolve.add(corr.matchedUsername);
      return { rec, corr };
    });

    // Resolve usernames -> customerId using Customer and Subscription
    const customerByPppoe = new Map<string, number>();
    const subByUsername = new Map<string, number>();

    const usernames = Array.from(usernamesToResolve);
    if (usernames.length) {
      const customers = await this.customerRepo.find({
        where: { pppoeUsername: In(usernames) },
      });
      for (const c of customers) {
        if (c.pppoeUsername) customerByPppoe.set(c.pppoeUsername, c.id);
      }

      const subs = await this.subscriptionRepo.find({
        where: { username: In(usernames) },
      });
      for (const s of subs) {
        subByUsername.set(s.username, s.customerId);
      }
    }

    let matched = 0;
    let unmatched = 0;
    let ambiguous = 0;

    for (const { rec, corr } of matchedDrafts) {
      if (corr.matchStatus === 'MATCHED') matched++;
      else if (corr.matchStatus === 'AMBIGUOUS') ambiguous++;
      else unmatched++;

      const customerId = corr.matchedUsername
        ? customerByPppoe.get(corr.matchedUsername) ||
          subByUsername.get(corr.matchedUsername)
        : undefined;

      entities.push(
        this.natLogRepo.create({
          sourceId: source.id,
          nasId: source.nasId,
          rawRecord: rec.rawRecord,
          parseStatus: rec.parseStatus,
          timestamp: rec.timestamp,
          protocol: rec.protocol,
          srcIp: rec.srcIp,
          srcPort: rec.srcPort,
          dstIp: rec.dstIp,
          dstPort: rec.dstPort,
          translatedIp: rec.translatedIp,
          translatedPort: rec.translatedPort,
          interfaceIn: rec.interfaceIn,
          interfaceOut: rec.interfaceOut,
          natRule: rec.natRule,
          action: rec.action,
          matchStatus: corr.matchStatus,
          matchedUsername: corr.matchedUsername,
          customerId,
          acctSessionId: corr.acctSessionId,
          ambiguityReason: corr.ambiguityReason,
          matchCandidates: corr.matchCandidates,
        }),
      );
    }

    // Save in chunks
    const chunkSize = 200;
    let saved = 0;
    for (let i = 0; i < entities.length; i += chunkSize) {
      const chunk = entities.slice(i, i + chunkSize);
      await this.natLogRepo.save(chunk);
      saved += chunk.length;
    }

    const parseErrors = entities
      .filter((e) => e.parseStatus !== 'PARSED')
      .map((e) => ({ raw: e.rawRecord, status: e.parseStatus }));

    source.lastSeenAt = receivedAt;
    source.lastRecordCount = saved;
    source.isHealthy = true;
    source.lastError = error
      ? `RADIUS correlation degraded: ${error}`
      : parseErrors.length
        ? `${parseErrors.length} record(s) partially parsed`
        : undefined;
    await this.sourceRepo.save(source);

    return {
      sourceId: source.id,
      received: parsedList.length,
      saved,
      matched,
      unmatched,
      ambiguous,
      radiusAvailable: available,
      parseErrors: parseErrors.slice(0, 20),
    };
  }

  // ==================== SEARCH & EXPORT ====================

  private async buildSearchQuery(query: any) {
    const qb = this.natLogRepo.createQueryBuilder('log');

    if (query.from) {
      qb.andWhere('log.timestamp >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('log.timestamp <= :to', { to: new Date(query.to) });
    }
    if (query.ip) {
      qb.andWhere(
        '(log.srcIp = :ip OR log.translatedIp = :ip OR log.dstIp = :ip)',
        { ip: query.ip },
      );
    }
    if (query.port) {
      const port = Number(query.port);
      qb.andWhere(
        '(log.srcPort = :port OR log.translatedPort = :port OR log.dstPort = :port)',
        { port },
      );
    }
    if (query.protocol) {
      qb.andWhere('log.protocol = :protocol', {
        protocol: String(query.protocol).toUpperCase(),
      });
    }
    if (query.username) {
      qb.andWhere('log.matchedUsername = :username', { username: query.username });
    }
    if (query.customerId) {
      qb.andWhere('log.customerId = :customerId', {
        customerId: Number(query.customerId),
      });
    }
    if (query.matchStatus) {
      qb.andWhere('log.matchStatus = :matchStatus', {
        matchStatus: String(query.matchStatus).toUpperCase(),
      });
    }
    if (query.sourceId) {
      qb.andWhere('log.sourceId = :sourceId', { sourceId: Number(query.sourceId) });
    }
    if (query.nasId) {
      qb.andWhere('log.nasId = :nasId', { nasId: Number(query.nasId) });
    }

    qb.orderBy('log.timestamp', 'DESC');
    return qb;
  }

  async searchNatLogs(query: any) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));

    const qb = await this.buildSearchQuery(query);
    const [logs, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      logs,
      total,
      page,
      limit,
      evidenceNotice:
        'Records marked UNMATCHED or AMBIGUOUS are shown with reasons/candidates; do not treat them as confirmed subscriber attribution.',
    };
  }

  async exportNatLogs(query: any, format: string = 'csv') {
    const fmt = format.toLowerCase() === 'json' ? 'json' : 'csv';
    const qb = await this.buildSearchQuery(query);
    const logs = await qb.take(5000).getMany();

    const exportedAt = new Date().toISOString();
    const authorisedBy = query.authorisedBy || 'NOC_ADMIN';

    if (fmt === 'json') {
      const content = JSON.stringify(
        { exportedAt, authorisedBy, count: logs.length, logs },
        null,
        2,
      );
      return {
        filename: `nat-logs-${Date.now()}.json`,
        mimeType: 'application/json',
        count: logs.length,
        content,
      };
    }

    const headers = [
      'id',
      'timestamp',
      'srcIp',
      'srcPort',
      'dstIp',
      'dstPort',
      'protocol',
      'translatedIp',
      'translatedPort',
      'matchStatus',
      'matchedUsername',
      'customerId',
      'acctSessionId',
      'ambiguityReason',
      'rawRecord',
    ];
    const escape = (v: any) => {
      if (v === undefined || v === null) return '';
      const s = String(v).replace(/"/g, '""');
      return `"${s}"`;
    };
    const rows = logs.map((l) =>
      [
        l.id,
        l.timestamp instanceof Date ? l.timestamp.toISOString() : l.timestamp,
        l.srcIp,
        l.srcPort,
        l.dstIp,
        l.dstPort,
        l.protocol,
        l.translatedIp,
        l.translatedPort,
        l.matchStatus,
        l.matchedUsername,
        l.customerId,
        l.acctSessionId,
        l.ambiguityReason,
        l.rawRecord,
      ]
        .map(escape)
        .join(','),
    );
    const content = `${headers.join(',')}\n${rows.join('\n')}\n`;
    return {
      filename: `nat-logs-${Date.now()}.csv`,
      mimeType: 'text/csv',
      count: logs.length,
      content,
    };
  }

  // ==================== RETENTION ====================

  async purgeExpiredLogs() {
    const settings = await this.systemService.getSettings();
    const defaultDays = Number(settings?.natLogRetentionDays || 90);

    const sources = await this.sourceRepo.find();
    let totalDeleted = 0;

    for (const source of sources) {
      const days = Number(source.retentionDays || defaultDays);
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const res = await this.natLogRepo.delete({
        sourceId: source.id,
        timestamp: LessThan(cutoff),
      });
      totalDeleted += res.affected || 0;
    }

    // Also purge logs with no source
    const fallbackCutoff = new Date(Date.now() - defaultDays * 24 * 60 * 60 * 1000);
    const nullSourceRes = await this.natLogRepo
      .createQueryBuilder()
      .delete()
      .where('sourceId IS NULL')
      .andWhere('timestamp < :cutoff', { cutoff: fallbackCutoff })
      .execute();
    totalDeleted += nullSourceRes.affected || 0;

    return {
      success: true,
      retentionDaysDefault: defaultDays,
      deleted: totalDeleted,
      purgedAt: new Date().toISOString(),
    };
  }

  // ==================== CONNECTION STATUS (#10) ====================

  private bytesToGb(bytes: number): number {
    return Number((bytes / (1024 * 1024 * 1024)).toFixed(3));
  }

  async getConnectionStatus(params: { customerId?: number; username?: string }) {
    let customer: Customer | null = null;
    if (params.customerId) {
      customer = await this.customerRepo.findOne({ where: { id: params.customerId } });
      if (!customer) throw new NotFoundException('Customer not found');
    } else if (params.username) {
      customer = await this.customerRepo.findOne({
        where: { pppoeUsername: params.username },
      });
    } else {
      throw new BadRequestException('customerId or username is required');
    }

    const username = params.username || customer?.pppoeUsername;
    const subscription = username || customer
      ? await this.subscriptionRepo.findOne({
          where: username
            ? { username }
            : { customerId: customer!.id },
          order: { id: 'DESC' },
        })
      : null;

    const accountStatus = {
      customerStatus: customer?.status || 'UNKNOWN',
      subscriptionStatus: subscription?.status || 'UNKNOWN',
      expiryDate: subscription?.expiryDate || null,
      planId: subscription?.planId || null,
      dataUsedMb: subscription?.dataUsedMb ?? 0,
    };

    let networkConfirmation: any = {
      online: false,
      source: 'NONE',
      ipAddress: null,
      acctSessionId: null,
      sessionStart: null,
      lastSeenAt: null,
      usageGb: { download: 0, upload: 0, total: 0 },
      note: 'No active RADIUS session found',
    };

    if (username) {
      try {
        const activeRows: RadiusSessionRow[] = await this.dataSource.query(
          `SELECT acctsessionid, username, framedipaddress, nasipaddress,
                  acctstarttime, acctstoptime, acctinputoctets, acctoutputoctets
           FROM radacct
           WHERE username = ? AND acctstoptime IS NULL
           ORDER BY acctstarttime DESC
           LIMIT 1`,
          [username],
        );

        if (activeRows.length) {
          const s = activeRows[0];
          const down = Number(s.acctinputoctets || 0);
          const up = Number(s.acctoutputoctets || 0);
          networkConfirmation = {
            online: true,
            source: 'RADIUS',
            ipAddress: s.framedipaddress,
            nasIpAddress: s.nasipaddress || null,
            acctSessionId: s.acctsessionid,
            sessionStart: s.acctstarttime,
            lastSeenAt: new Date().toISOString(),
            usageGb: {
              download: this.bytesToGb(down),
              upload: this.bytesToGb(up),
              total: this.bytesToGb(down + up),
            },
          };
        } else {
          // Last 24h accounting for usage visibility even if offline
          const recentRows: RadiusSessionRow[] = await this.dataSource.query(
            `SELECT acctsessionid, username, framedipaddress, acctstarttime, acctstoptime,
                    acctinputoctets, acctoutputoctets
             FROM radacct
             WHERE username = ? AND acctstarttime >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
             ORDER BY acctstarttime DESC
             LIMIT 50`,
            [username],
          );
          let down = 0;
          let up = 0;
          for (const r of recentRows) {
            down += Number(r.acctinputoctets || 0);
            up += Number(r.acctoutputoctets || 0);
          }
          if (recentRows.length) {
            const last = recentRows[0];
            networkConfirmation = {
              online: false,
              source: 'RADIUS',
              ipAddress: last.framedipaddress || null,
              acctSessionId: last.acctsessionid,
              sessionStart: last.acctstarttime,
              sessionStop: last.acctstoptime,
              lastSeenAt: last.acctstoptime || last.acctstarttime,
              usageGb: {
                download: this.bytesToGb(down),
                upload: this.bytesToGb(up),
                total: this.bytesToGb(down + up),
              },
              note: 'No active session; showing last 24h RADIUS accounting',
            };
          }
        }
      } catch (err: any) {
        networkConfirmation.note = `RADIUS accounting unavailable: ${err.message}`;
      }
    }

    const statusMismatch =
      (accountStatus.subscriptionStatus === 'ACTIVE' && !networkConfirmation.online) ||
      (accountStatus.subscriptionStatus !== 'ACTIVE' && networkConfirmation.online);

    return {
      customerId: customer?.id || subscription?.customerId || null,
      pppoeUsername: username || null,
      subscriptionStatus: accountStatus,
      networkConfirmation,
      statusMismatch,
    };
  }

  // ==================== NOC OVERVIEW ====================

  async getOverview() {
    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const nasList = await this.nasService.findAll();
    const devices = nasList.devices || [];
    const nasOnline = devices.filter((d: any) => d.status === 'ONLINE').length;
    const nasOffline = devices.length - nasOnline;

    const subscriptions = await this.subscriptionRepo.find();
    const activeSubs = subscriptions.filter((s) => s.status === 'ACTIVE').length;
    const expiredSubs = subscriptions.filter((s) => s.status === 'EXPIRED').length;

    let activeSessions = 0;
    let radiusAvailable = true;
    try {
      const rows = await this.dataSource.query(
        'SELECT COUNT(*) AS active FROM radacct WHERE acctstoptime IS NULL',
      );
      activeSessions = Number(rows?.[0]?.active || 0);
    } catch {
      radiusAvailable = false;
    }

    const [recentLogs, unmatched, ambiguous, totalLogs] = await Promise.all([
      this.natLogRepo.count({ where: { timestamp: LessThan(now) } }),
      this.natLogRepo.count({ where: { matchStatus: 'UNMATCHED' } }),
      this.natLogRepo.count({ where: { matchStatus: 'AMBIGUOUS' } }),
      this.natLogRepo.count(),
    ]);

    const last24hLogs = await this.natLogRepo
      .createQueryBuilder('log')
      .where('log.timestamp >= :last24h', { last24h })
      .getCount();

    const sourceHealth = await this.listSources();

    return {
      generatedAt: now.toISOString(),
      subscriptions: {
        total: subscriptions.length,
        active: activeSubs,
        expired: expiredSubs,
      },
      network: {
        radiusAvailable,
        activeSessions,
        nasDevices: {
          total: devices.length,
          online: nasOnline,
          offline: nasOffline,
        },
      },
      natLogs: {
        total: totalLogs,
        last24h: last24hLogs,
        unmatched,
        ambiguous,
        healthySources: sourceHealth.sources.filter((s) => s.effectiveHealthy).length,
        totalSources: sourceHealth.sources.length,
      },
    };
  }

  async refreshNetworkStatus() {
    const result = await this.nasService.healthCheckAll();
    return {
      refreshedAt: new Date().toISOString(),
      ...result,
    };
  }
}
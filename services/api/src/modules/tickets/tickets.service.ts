import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Ticket } from './entities/ticket.entity';
import { TicketNote } from './entities/ticket-note.entity';
import { NasService } from '../nas/nas.service';

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(
    @InjectRepository(Ticket)
    private readonly ticketRepo: Repository<Ticket>,
    @InjectRepository(TicketNote)
    private readonly noteRepo: Repository<TicketNote>,
    private readonly nasService: NasService,
  ) {}

  private calculateSlaDue(priority: string, createdAt = new Date()): Date {
    const hours = priority === 'CRITICAL' ? 4 : priority === 'HIGH' ? 8 : priority === 'MEDIUM' ? 24 : 48;
    const due = new Date(createdAt);
    due.setHours(due.getHours() + hours);
    return due;
  }

  async findAll(query: any) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const where: any = {};

    if (query.status) where.status = query.status;
    if (query.priority) where.priority = query.priority;
    if (query.zoneId) where.zoneId = Number(query.zoneId);
    if (query.assignedStaffId) where.assignedStaffId = Number(query.assignedStaffId);
    if (query.customerId) where.customerId = Number(query.customerId);

    const [tickets, total] = await this.ticketRepo.findAndCount({
      where,
      skip: (page - 1) * limit,
      take: limit,
      order: { createdAt: 'DESC' },
    });

    return {
      tickets: tickets.map((t) => ({
        ...t,
        slaBreached: t.slaDueAt ? new Date() > new Date(t.slaDueAt) && t.status !== 'RESOLVED' : false,
      })),
      total,
      page,
      limit,
    };
  }

  async findOne(id: number) {
    const ticket = await this.ticketRepo.findOne({ where: { id } });
    if (!ticket) throw new NotFoundException('Ticket not found');

    const notes = await this.noteRepo.find({
      where: { ticketId: id },
      order: { createdAt: 'ASC' },
    });

    let networkContext: any = null;
    if (ticket.category === 'NO_INTERNET' || ticket.category === 'SLOW_SPEED') {
      networkContext = await this.nasService.healthCheckAll().catch(() => null);
    }

    return {
      ...ticket,
      notes,
      networkContext,
    };
  }

  async create(dto: {
    customerId: number;
    subject: string;
    description: string;
    category?: string;
    priority?: string;
    zoneId?: number;
    authorType?: string;
  }) {
    if (!dto.customerId || !dto.subject) {
      throw new BadRequestException('customerId and subject are required');
    }

    const priority = dto.priority || 'MEDIUM';
    const ticketNumber = `APX-TKT-${Date.now().toString().slice(-6)}`;

    const ticket = this.ticketRepo.create({
      ticketNumber,
      customerId: dto.customerId,
      zoneId: dto.zoneId,
      subject: dto.subject,
      description: dto.description,
      category: dto.category || 'GENERAL',
      priority,
      status: 'OPEN',
      slaDueAt: this.calculateSlaDue(priority),
    });

    const saved = await this.ticketRepo.save(ticket);

    await this.noteRepo.save(
      this.noteRepo.create({
        ticketId: saved.id,
        authorType: dto.authorType || 'CUSTOMER',
        note: `Ticket created: ${dto.description}`,
        isInternal: false,
      }),
    );

    return saved;
  }

  async assignStaff(id: number, staffId: number, actorId?: number) {
    const ticket = await this.ticketRepo.findOne({ where: { id } });
    if (!ticket) throw new NotFoundException('Ticket not found');

    ticket.assignedStaffId = staffId;
    if (ticket.status === 'OPEN') ticket.status = 'IN_PROGRESS';
    await this.ticketRepo.save(ticket);

    await this.noteRepo.save(
      this.noteRepo.create({
        ticketId: id,
        authorId: actorId,
        authorType: 'STAFF',
        note: `Assigned to staff ID ${staffId}`,
        isInternal: true,
      }),
    );

    return ticket;
  }

  async addNote(id: number, dto: { note: string; authorId?: number; authorType?: string; isInternal?: boolean }) {
    const ticket = await this.ticketRepo.findOne({ where: { id } });
    if (!ticket) throw new NotFoundException('Ticket not found');

    const savedNote = await this.noteRepo.save(
      this.noteRepo.create({
        ticketId: id,
        authorId: dto.authorId,
        authorType: dto.authorType || 'STAFF',
        note: dto.note,
        isInternal: dto.isInternal ?? true,
      }),
    );

    return savedNote;
  }

  async updateStatus(id: number, status: string, resolutionSummary?: string, actorId?: number) {
    const allowed = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
    if (!allowed.includes(status)) {
      throw new BadRequestException(`Invalid status. Allowed: ${allowed.join(', ')}`);
    }

    const ticket = await this.ticketRepo.findOne({ where: { id } });
    if (!ticket) throw new NotFoundException('Ticket not found');

    const previous = ticket.status;
    ticket.status = status;
    if (status === 'RESOLVED' || status === 'CLOSED') {
      ticket.resolvedAt = new Date();
      if (resolutionSummary) ticket.resolutionSummary = resolutionSummary;
    }

    await this.ticketRepo.save(ticket);

    await this.noteRepo.save(
      this.noteRepo.create({
        ticketId: id,
        authorId: actorId,
        authorType: 'STAFF',
        note: `Status changed: ${previous} → ${status}${resolutionSummary ? ` | ${resolutionSummary}` : ''}`,
        isInternal: true,
      }),
    );

    return ticket;
  }

  async getCustomerHistory(customerId: number) {
    const tickets = await this.ticketRepo.find({
      where: { customerId },
      order: { createdAt: 'DESC' },
    });
    return { customerId, total: tickets.length, tickets };
  }
}
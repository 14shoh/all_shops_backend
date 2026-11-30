import { Controller, Post, Body, UseGuards, Req, HttpCode } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { Roles } from './decorators/roles.decorator';
import { RolesGuard } from './guards/roles.guard';
import { CurrentUser } from './decorators/current-user.decorator';
import { UserRole } from '../users/entities/user.entity';

// Лимит попыток входа в минуту; LOGIN_RATE_LIMIT позволяет поднять его для тестов
const loginLimit = () => Number(process.env.LOGIN_RATE_LIMIT) || 10;

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * Не больше 10 попыток входа в минуту с одного адреса (LOGIN_RATE_LIMIT) —
   * иначе пароль можно перебирать без ограничений.
   */
  @Post('login')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: loginLimit, ttl: 60_000 } })
  async login(@Body() loginDto: LoginDto, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress;
    return this.authService.login(loginDto, ip);
  }

  /**
   * Продление сессии: по ещё действующему токену выдаёт новый.
   * Приложения вызывают его при запуске, чтобы продавца не выбрасывало
   * посреди смены. Заблокированный пользователь продлить токен не сможет.
   */
  @Post('refresh')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard, JwtAuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async refresh(@CurrentUser() user: any) {
    return this.authService.refresh(user.id);
  }

  @Post('register')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  async register(@Body() registerDto: RegisterDto) {
    return this.authService.register(registerDto);
  }
}

{region 'x'}
IF a THEN
    {warning disable C0195}
    b();
    {warning restore C0195}
END_IF
{endregion}

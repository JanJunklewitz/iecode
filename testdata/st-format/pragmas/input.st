{region 'x'}
if a then
{warning disable C0195}
b();
{warning restore C0195}
end_if
{endregion}
